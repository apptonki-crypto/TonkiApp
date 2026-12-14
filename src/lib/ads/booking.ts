import { Prisma } from "src/generated/prisma/client";
import prisma from "src/lib/db";
import {
  AD_BOOKING_AWAITING,
  AD_HOLD_MINUTES,
  AD_MAX_DAYS,
  AD_MAX_START_AHEAD_DAYS,
  AD_TARGET_POST,
  ADS_UNAVAILABLE,
  readAdsWallet,
} from "src/lib/ads/config";
import { daysInclusive, todayKey } from "src/lib/ads/days";
import { intentFromBooking, withPayerFunds } from "src/lib/ads/intent";
import { assertCapacity, SlotFullError } from "src/lib/ads/capacity";
import type { CreateAdBookingInput } from "src/lib/ads/schemas";
import type { AdBookingView, AdPaymentIntent } from "src/lib/ads/types";
import { bookingViewSelect, effectiveBookingStatus, toBookingView } from "src/lib/ads/view";
import {
  createPaymentMemo,
  readHorizonUrl,
  readSettlementNetwork,
  settlementAssetCode,
} from "src/lib/charges/settlement/config";
import { checkDestinationAccount } from "src/lib/charges/settlement/horizon";
import { assetFromColumns } from "src/lib/charges/settlement/intent";
import { readPayerAccount } from "src/lib/wallet/funds";

export type CreateAdBookingResult =
  | { ok: true; created: boolean; booking: AdBookingView; intent: AdPaymentIntent | null }
  | { ok: false; status: number; error: string };

export type AdBookingDeps = {
  now?: () => Date;
  checkDestination?: typeof checkDestinationAccount;
  readPayer?: typeof readPayerAccount;
};

const bookingSelect = {
  ...bookingViewSelect,
  placement_id: true,
  pay_asset_issuer: true,
  pay_amount: true,
  pay_destination: true,
  pay_memo: true,
  pay_network: true,
} as const;

type BookingRow = Prisma.AdBookingGetPayload<{ select: typeof bookingSelect }>;

const fail = (status: number, error: string) => ({ ok: false as const, status, error });

/**
 * Crea una reserva sin pagar y congela su pago (monto, destino, memo, 30 min de apartado).
 * Repetir la misma `idempotency_key` devuelve la misma reserva: un doble clic no compra dos veces.
 * Con `capacity_per_day` bloquea la fila del placement para que dos compras a la vez no sobrevendan.
 * Camino crítico: llave → (placement → Horizon ‖ local ‖ oferta ‖ wallet) → transacción → saldo.
 */
export async function createAdBooking(
  adminId: string,
  input: CreateAdBookingInput,
  deps: AdBookingDeps = {},
  /** `campaignId`: el anuncio se compra junto con un campaign. Solo se enlaza; se paga aparte. */
  link: { campaignId?: string } = {}
): Promise<CreateAdBookingResult> {
  const now = (deps.now ?? (() => new Date()))();

  const previous = await findByKey(adminId, input.idempotency_key);
  if (previous) return replay(previous, input, adminId, now, deps);

  const today = todayKey(now);
  if (input.start_day < today) return fail(400, "La fecha de inicio ya pasó.");
  if (input.end_day < input.start_day) {
    return fail(400, "La fecha de fin no puede ser antes de la de inicio.");
  }
  const days = daysInclusive(input.start_day, input.end_day);
  if (days > AD_MAX_DAYS) return fail(400, `Un anuncio dura como máximo ${AD_MAX_DAYS} días.`);
  if (daysInclusive(today, input.start_day) - 1 > AD_MAX_START_AHEAD_DAYS) {
    return fail(400, `Solo puedes reservar hasta ${AD_MAX_START_AHEAD_DAYS} días adelante.`);
  }

  // Barato y sin I/O: si Tonki no tiene wallet para cobrar, no tiene caso consultar nada.
  const destination = readAdsWallet();
  if (!destination) return fail(503, ADS_UNAVAILABLE);
  const network = readSettlementNetwork();

  // Las consultas no dependen entre sí: van en paralelo. La revisión en Horizon solo espera
  // al placement (necesita su activo), no a las demás.
  const placementQuery = prisma.adPlacement.findUnique({ where: { code: input.placement_code } });
  const [placement, establishment, postOwned, payer, destinationCheck] = await Promise.all([
    placementQuery,
    prisma.establishment.findFirst({
      where: {
        admin_id: adminId,
        ...(input.establishment_id ? { establishment_id: input.establishment_id } : {}),
      },
      orderBy: { created_at: "asc" },
      select: { establishment_id: true },
    }),
    input.target_type === AD_TARGET_POST
      ? prisma.post
          .findFirst({ where: { post_id: input.target_post_id, author_id: adminId }, select: { post_id: true } })
          .then(Boolean)
      : Promise.resolve(true),
    prisma.user.findUnique({ where: { user_id: adminId }, select: { wallet_address: true } }),
    placementQuery.then((p) => {
      const asset = p?.active ? assetFromColumns(p.price_asset_code, p.price_asset_issuer) : null;
      return asset
        ? (deps.checkDestination ?? checkDestinationAccount)(readHorizonUrl(network), destination, asset)
        : null;
    }),
  ]);

  if (!placement || !placement.active) return fail(404, "Ese espacio de anuncio no existe.");
  const asset = assetFromColumns(placement.price_asset_code, placement.price_asset_issuer);
  if (!asset) {
    console.error(`[anuncios] ${placement.code}: activo de precio no válido`);
    return fail(503, ADS_UNAVAILABLE);
  }
  if (!establishment) {
    return input.establishment_id
      ? fail(404, "Ese local no es de tu negocio.")
      : fail(409, "Primero completa el perfil de tu negocio.");
  }
  if (!postOwned) return fail(404, "Esa oferta no es de tu negocio.");
  if (destinationCheck === "missing" || destinationCheck === "no_trustline") {
    console.error(
      `[anuncios] la wallet ${destination} no puede recibir ${settlementAssetCode(asset)} en ${network}: ${destinationCheck}`
    );
    return fail(503, ADS_UNAVAILABLE);
  }

  const amount = placement.price_per_day.mul(days);
  const data = {
    placement_id: placement.placement_id,
    establishment_id: establishment.establishment_id,
    admin_id: adminId,
    start_day: input.start_day,
    end_day: input.end_day,
    days,
    price_per_day: placement.price_per_day,
    amount,
    target_type: input.target_type,
    target_post_id: input.target_type === AD_TARGET_POST ? input.target_post_id : null,
    title: input.title,
    image_url: input.image_url,
    status: AD_BOOKING_AWAITING,
    hold_expires_at: new Date(now.getTime() + AD_HOLD_MINUTES * 60 * 1000),
    idempotency_key: input.idempotency_key,
    pay_asset_code: settlementAssetCode(asset),
    pay_asset_issuer: asset.type === "native" ? null : asset.issuer,
    pay_amount: amount,
    pay_destination: destination,
    pay_network: network,
    pay_memo: createPaymentMemo(),
    campaign_id: link.campaignId ?? null,
  };

  let row: BookingRow;
  try {
    row = await prisma.$transaction(async (tx) => {
      await assertCapacity(tx, {
        placementId: placement.placement_id,
        capacity: placement.capacity_per_day,
        from: input.start_day,
        to: input.end_day,
        now,
      });
      return tx.adBooking.create({ data, select: bookingSelect });
    });
  } catch (err) {
    if (err instanceof SlotFullError) return fail(409, err.message);
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      // Otra petición con la misma llave ganó la carrera: devolvemos la suya.
      const winner = await findByKey(adminId, input.idempotency_key);
      if (winner) return replay(winner, input, adminId, now, deps);
    }
    throw err;
  }

  return {
    ok: true,
    created: true,
    booking: toBookingView(row, now),
    intent: await intentWithFunds(row, payer?.wallet_address, now, deps),
  };
}

function findByKey(adminId: string, key: string) {
  return prisma.adBooking.findUnique({
    where: { admin_id_idempotency_key: { admin_id: adminId, idempotency_key: key } },
    select: bookingSelect,
  });
}

async function replay(
  row: BookingRow,
  input: CreateAdBookingInput,
  adminId: string,
  now: Date,
  deps: AdBookingDeps
): Promise<CreateAdBookingResult> {
  const same =
    row.placement.code === input.placement_code &&
    row.start_day === input.start_day &&
    row.end_day === input.end_day &&
    row.target_type === input.target_type;
  if (!same) return fail(409, "Esa compra ya se registró con otros datos. Recarga e intenta de nuevo.");
  const payer =
    effectiveBookingStatus(row, now) === AD_BOOKING_AWAITING
      ? await prisma.user.findUnique({ where: { user_id: adminId }, select: { wallet_address: true } })
      : null;
  return {
    ok: true,
    created: false,
    booking: toBookingView(row, now),
    intent: await intentWithFunds(row, payer?.wallet_address, now, deps),
  };
}

/** Solo una reserva sin pagar y vigente trae pago a firmar. */
async function intentWithFunds(
  row: BookingRow,
  payerAddress: string | null | undefined,
  now: Date,
  deps: AdBookingDeps
): Promise<AdPaymentIntent | null> {
  if (effectiveBookingStatus(row, now) !== AD_BOOKING_AWAITING) return null;
  const intent = intentFromBooking(row);
  return intent ? withPayerFunds(intent, payerAddress, deps.readPayer) : null;
}
