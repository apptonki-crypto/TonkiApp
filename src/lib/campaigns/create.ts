import { Prisma } from "src/generated/prisma/client";
import { createAdBooking, type AdBookingDeps } from "src/lib/ads/booking";
import { AD_STRIP_PLACEMENT_CODE } from "src/lib/ads/config";
import { addDays, daysInclusive, todayKey } from "src/lib/ads/days";
import type { AdPaymentIntent } from "src/lib/ads/types";
import {
  CAMPAIGN_AWAITING_FUNDING,
  CAMPAIGN_MAX_BUDGET,
  CAMPAIGN_MAX_DAYS,
  CAMPAIGN_MAX_START_AHEAD_DAYS,
  CAMPAIGN_MIN_BUDGET,
  CAMPAIGN_MIN_PER_WINNER,
  CAMPAIGNS_UNAVAILABLE,
  readCampaignAsset,
} from "src/lib/campaigns/config";
import type { CreateCampaignInput } from "src/lib/campaigns/schemas";
import { campaignSelect, toCampaignView, type CampaignRow, type CampaignView } from "src/lib/campaigns/view";
import { readSettlementNetwork, readHorizonUrl } from "src/lib/charges/settlement/config";
import { checkDestinationAccount } from "src/lib/charges/settlement/horizon";
import prisma from "src/lib/db";

type Fail = { ok: false; status: number; error: string };

/** Resultado del anuncio opcional: se reporta aparte porque su cuota es otro pago. */
export type CampaignAdResult =
  | { ok: true; booking_id: string; intent: AdPaymentIntent | null }
  | { ok: false; status: number; error: string };

export type CreateCampaignResult =
  | { ok: true; created: boolean; campaign: CampaignView; ad: CampaignAdResult | null }
  | Fail;

export type CreateCampaignDeps = AdBookingDeps & { createAd?: typeof createAdBooking };

const fail = (status: number, error: string): Fail => ({ ok: false, status, error });

/**
 * Crea un campaign de un local con su presupuesto (bucket de recompensas en USDC con emisor fijo),
 * fechas y reglas de pago. Queda `awaiting_funding`.
 *
 * La cuota del anuncio va por separado: si viene `ad`, se crea una `AdBooking` enlazada con su
 * propio pago (a Tonki, en el activo del placement). Nunca se descuenta del presupuesto ni entra
 * al ledger del campaign.
 *
 * Idempotente por (negocio, idempotency_key): repetir devuelve el mismo campaign; si el anuncio
 * había fallado, se reintenta con la misma llave derivada.
 */
export async function createCampaign(
  adminId: string,
  input: CreateCampaignInput,
  deps: CreateCampaignDeps = {}
): Promise<CreateCampaignResult> {
  const now = (deps.now ?? (() => new Date()))();

  const previous = await findByKey(adminId, input.idempotency_key);
  if (previous) {
    if (!sameRequest(previous, input)) {
      return fail(409, "Esa llave ya se usó para otro campaign.");
    }
    return finish(adminId, previous, input, false, now, deps);
  }

  // 1. Fechas: desde hoy (CDMX), máximo 90 días de duración y 90 días de anticipación.
  const today = todayKey(now);
  if (input.start_day < today) return fail(400, "El campaign no puede empezar en el pasado.");
  if (input.end_day < input.start_day) return fail(400, "La fecha de fin es antes del inicio.");
  const days = daysInclusive(input.start_day, input.end_day);
  if (days > CAMPAIGN_MAX_DAYS) return fail(400, `Un campaign dura máximo ${CAMPAIGN_MAX_DAYS} días.`);
  if (input.start_day > addDays(today, CAMPAIGN_MAX_START_AHEAD_DAYS)) {
    return fail(400, `Solo se puede programar hasta ${CAMPAIGN_MAX_START_AHEAD_DAYS} días adelante.`);
  }

  // 2. Reglas de pago: una visita calificada por día, así que no se pueden pedir más que días.
  if (input.min_qualified_visits > days) {
    return fail(400, "Se piden más visitas que días tiene el campaign.");
  }

  // 3. Presupuesto.
  const budget = new Prisma.Decimal(input.budget_amount);
  if (budget.lt(CAMPAIGN_MIN_BUDGET) || budget.gt(CAMPAIGN_MAX_BUDGET)) {
    return fail(400, `El presupuesto va de ${CAMPAIGN_MIN_BUDGET} a ${CAMPAIGN_MAX_BUDGET}.`);
  }
  if (budget.div(input.max_winners).lt(CAMPAIGN_MIN_PER_WINNER)) {
    return fail(400, `Con ese presupuesto a cada ganador le tocaría menos de ${CAMPAIGN_MIN_PER_WINNER}.`);
  }

  // 4. Activo y emisor: los fija Tonki; si el cliente manda otros, se rechaza (no se corrige en silencio).
  const asset = readCampaignAsset();
  if (!asset) {
    console.error("[campaigns] falta CAMPAIGN_ASSET (USDC:ISSUER)");
    return fail(503, CAMPAIGNS_UNAVAILABLE);
  }
  if (
    (input.asset_code && input.asset_code.toUpperCase() !== asset.code.toUpperCase()) ||
    (input.asset_issuer && input.asset_issuer !== asset.issuer)
  ) {
    return fail(400, `Los campaigns se fondean en ${asset.code} del emisor ${asset.issuer}.`);
  }

  // 5. Anuncio opcional: dentro de las fechas del campaign.
  if (input.ad) {
    const adStart = input.ad.start_day ?? input.start_day;
    const adEnd = input.ad.end_day ?? input.end_day;
    if (adStart < input.start_day || adEnd > input.end_day) {
      return fail(400, "El anuncio tiene que caer dentro de las fechas del campaign.");
    }
  }

  // 6. Tienda y wallet del comercio (en paralelo: no dependen entre sí).
  const [establishment, admin] = await Promise.all([
    prisma.establishment.findFirst({
      where: { admin_id: adminId, ...(input.establishment_id ? { establishment_id: input.establishment_id } : {}) },
      orderBy: { created_at: "asc" },
      select: { establishment_id: true },
    }),
    prisma.user.findUnique({ where: { user_id: adminId }, select: { wallet_address: true } }),
  ]);
  if (!establishment) {
    return input.establishment_id
      ? fail(404, "Ese local no es de tu negocio.")
      : fail(409, "Primero completa el perfil de tu negocio.");
  }
  const merchantWallet = input.merchant_wallet ?? admin?.wallet_address?.trim() ?? "";
  if (!merchantWallet) return fail(409, "Agrega una wallet a tu negocio para recibir el rendimiento.");

  // La wallet del comercio recibirá USDC: tiene que existir y tener línea de confianza.
  const network = readSettlementNetwork();
  const check = await (deps.checkDestination ?? checkDestinationAccount)(readHorizonUrl(network), merchantWallet, {
    type: asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    code: asset.code,
    issuer: asset.issuer,
  });
  if (check === "missing") return fail(409, "Esa wallet no existe en la red.");
  if (check === "no_trustline") return fail(409, `Esa wallet no tiene línea de confianza para ${asset.code}.`);
  if (check === "unavailable") return fail(503, "No pudimos revisar la wallet. Intenta de nuevo.");

  let row: CampaignRow;
  try {
    row = await prisma.campaign.create({
      data: {
        establishment_id: establishment.establishment_id,
        admin_id: adminId,
        name: input.name,
        budget_amount: budget,
        asset_code: asset.code,
        asset_issuer: asset.issuer,
        network,
        start_day: input.start_day,
        end_day: input.end_day,
        criteria: input.criteria,
        max_winners: input.max_winners,
        min_qualified_visits: input.min_qualified_visits,
        merchant_wallet: merchantWallet,
        status: CAMPAIGN_AWAITING_FUNDING,
        idempotency_key: input.idempotency_key,
      },
      select: campaignSelect,
    });
  } catch (err) {
    // Doble clic: la otra petición ganó la carrera con la misma llave.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const winner = await findByKey(adminId, input.idempotency_key);
      if (winner && sameRequest(winner, input)) return finish(adminId, winner, input, false, now, deps);
      return fail(409, "Esa llave ya se usó para otro campaign.");
    }
    throw err;
  }
  return finish(adminId, row, input, true, now, deps);
}

function findByKey(adminId: string, key: string) {
  return prisma.campaign.findUnique({
    where: { admin_id_idempotency_key: { admin_id: adminId, idempotency_key: key } },
    select: campaignSelect,
  });
}

/** Un reintento tiene que pedir lo mismo; otra cosa con la misma llave es un error del cliente. */
function sameRequest(row: CampaignRow, input: CreateCampaignInput): boolean {
  return (
    row.name === input.name &&
    row.budget_amount.equals(input.budget_amount) &&
    row.start_day === input.start_day &&
    row.end_day === input.end_day &&
    row.max_winners === input.max_winners &&
    (!input.establishment_id || row.establishment_id === input.establishment_id)
  );
}

async function finish(
  adminId: string,
  row: CampaignRow,
  input: CreateCampaignInput,
  created: boolean,
  now: Date,
  deps: CreateCampaignDeps
): Promise<CreateCampaignResult> {
  let ad: CampaignAdResult | null = null;
  if (input.ad) {
    const r = await (deps.createAd ?? createAdBooking)(
      adminId,
      {
        placement_code: AD_STRIP_PLACEMENT_CODE,
        establishment_id: row.establishment_id,
        start_day: input.ad.start_day ?? row.start_day,
        end_day: input.ad.end_day ?? row.end_day,
        target_type: input.ad.target_type,
        target_post_id: input.ad.target_post_id,
        title: input.ad.title,
        image_url: input.ad.image_url,
        idempotency_key: `${input.idempotency_key}-ad`,
      },
      deps,
      { campaignId: row.campaign_id }
    );
    ad = r.ok ? { ok: true, booking_id: r.booking.booking_id, intent: r.intent } : r;
  }
  // Si se creó el anuncio, vuelve a leer para que aparezca en `ad_fees`.
  const fresh = ad?.ok
    ? ((await prisma.campaign.findUnique({ where: { campaign_id: row.campaign_id }, select: campaignSelect })) ?? row)
    : row;
  return { ok: true, created, campaign: toCampaignView(fresh, now), ad };
}
