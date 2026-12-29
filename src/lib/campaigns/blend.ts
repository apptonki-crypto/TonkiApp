/**
 * Supply a Blend (tarjeta #4) y withdraw de Blend (tarjeta #5) del bucket de un campaign.
 *
 * - Supply: un campaign `active` (presupuesto cubierto) que aún no termina deposita su principal
 *   (Σ depósitos confirmados) en el pool. Se guarda la posición: pool, dueño (la wallet de
 *   campaigns) y los bTokens que le tocaron, porque la wallet es compartida por todos.
 * - Withdraw: al terminar el campaign se retiran solo sus bTokens. El monto real recibido sale
 *   del evento del pool y se pasa al ledger, junto con el rendimiento realizado; luego se
 *   concilia (tarea 5 de Backend 2).
 *
 * Convención del ledger (la de reconcile-math): supply −, withdraw +, realized_yield con signo.
 *
 * Seguridad ante caídas (la escritura en Stellar nunca va dentro de una transacción de BD):
 *   1. se arma y firma la transacción: su hash ya se conoce;
 *   2. se guarda la fila `pending` con ese hash, bajo `FOR UPDATE` del campaign: dos corridas a
 *      la vez dejan una sola fila y la otra no envía nada;
 *   3. se envía y se espera; al confirmar, la fila pasa a `confirmed` con el monto del evento.
 * Si el proceso cae entre 2 y 3, la siguiente corrida busca ese hash (`settlePendingBlendEntry`)
 * y termina el trabajo sin reenviar. Un supply o withdraw pendiente impide otro igual, y un
 * withdraw pendiente bloquea la conciliación: nunca se paga dos veces ni se concilia a medias.
 */
import { Keypair } from "@stellar/stellar-sdk";

import { Prisma } from "src/generated/prisma/client";
import prisma from "src/lib/db";
import { todayKey } from "src/lib/ads/days";
import { readBlendConfig, type BlendConfig } from "src/lib/blend/config";
import { B_RATE_SCALAR, createBlendPoolClient, type BlendPoolClient, type PoolOp, type SubmitOutcome } from "src/lib/blend/pool";
import { CAMPAIGN_ACTIVE, LEDGER_CONFIRMED, LEDGER_DEPOSIT } from "src/lib/campaigns/config";
import { readCampaignDepositWallet } from "src/lib/campaigns/deposit";
import { reconcileCampaign } from "src/lib/campaigns/reconcile";

export const LEDGER_SUPPLY = "supply";
export const LEDGER_WITHDRAW = "withdraw";
export const LEDGER_REALIZED_YIELD = "realized_yield";
export const LEDGER_PENDING = "pending";
/** La transacción no entró a la red: la fila no cuenta y se puede reintentar. */
export const LEDGER_FAILED = "failed";
/** Estados desde los que se retira al terminar (blocked: la conciliación corrió antes del retiro). */
export const WITHDRAWABLE_STATUSES = ["active", "closed", "blocked"] as const;
/** Una pendiente sin rastro en el RPC se da por perdida solo pasado este tiempo. */
export const PENDING_GRACE_MS = 5 * 60_000;

const STROOPS = new Prisma.Decimal(10_000_000);
export const toStroops = (d: Prisma.Decimal): bigint => BigInt(d.mul(STROOPS).toFixed(0, Prisma.Decimal.ROUND_DOWN));
export const fromStroops = (n: bigint): Prisma.Decimal => new Prisma.Decimal(n.toString()).div(STROOPS);

export type BlendDeps = {
  client: BlendPoolClient;
  config: BlendConfig;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  reconcile?: typeof reconcileCampaign;
  /** Intentos de leer el resultado tras enviar (uno por segundo y medio). */
  waitAttempts?: number;
};

export type BlendStepResult =
  | { ok: true; action: "supplied" | "withdrawn"; tx_hash: string; amount: string; b_tokens: string }
  | { ok: true; action: "pending"; tx_hash: string }
  | { ok: true; action: "skipped"; reason: string }
  | { ok: false; status: number; error: string; tx_hash?: string };

/** Firma de la wallet de campaigns. Nula si falta, no es válida o no es `CAMPAIGN_WALLET_ADDRESS`. */
export function readCampaignWalletSigner(env: Record<string, string | undefined> = process.env): Keypair | null {
  const secret = env.CAMPAIGN_WALLET_SECRET?.trim() ?? "";
  const wallet = readCampaignDepositWallet(env);
  if (!secret || !wallet) return null;
  try {
    const kp = Keypair.fromSecret(secret);
    return kp.publicKey() === wallet ? kp : null;
  } catch {
    return null;
  }
}

/** Dependencias reales; nulas si la wallet de campaigns no está configurada para firmar. */
export function defaultBlendDeps(): BlendDeps | null {
  const signer = readCampaignWalletSigner();
  if (!signer) return null;
  const config = readBlendConfig();
  return { client: createBlendPoolClient(config, signer), config };
}

const sleepMs = (ms: number) => new Promise<void>((s) => setTimeout(s, ms));
const ACTIVE_ROWS = { in: [LEDGER_PENDING, LEDGER_CONFIRMED] };

type CampaignForBlend = {
  campaign_id: string;
  status: string;
  end_day: string;
  asset_code: string;
  asset_issuer: string;
  network: string;
  blend_b_tokens: Prisma.Decimal | null;
};

const campaignForBlendSelect = {
  campaign_id: true,
  status: true,
  end_day: true,
  asset_code: true,
  asset_issuer: true,
  network: true,
  blend_b_tokens: true,
} as const;

function sameAssetAsPool(c: CampaignForBlend, config: BlendConfig): boolean {
  return c.asset_code === "USDC" && c.asset_issuer === config.usdcIssuer;
}

async function confirmedSum(campaignId: string, kind: string, db: Pick<typeof prisma, "campaignLedgerEntry"> = prisma) {
  const agg = await db.campaignLedgerEntry.aggregate({
    where: { campaign_id: campaignId, kind, status: LEDGER_CONFIRMED },
    _sum: { amount: true },
  });
  return agg._sum.amount ?? new Prisma.Decimal(0);
}

/** ¿Ya hay un supply/withdraw pendiente o confirmado? (Antes de simular: sin fondos, simular falla.) */
async function hasActiveRow(campaignId: string, kind: string, db: Pick<typeof prisma, "campaignLedgerEntry"> = prisma) {
  return (await db.campaignLedgerEntry.count({ where: { campaign_id: campaignId, kind, status: ACTIVE_ROWS } })) > 0;
}

async function waitOutcome(hash: string, op: PoolOp, deps: BlendDeps): Promise<SubmitOutcome> {
  const attempts = deps.waitAttempts ?? 30;
  let last: SubmitOutcome = { status: "not_found" };
  for (let i = 0; i < attempts; i++) {
    last = await deps.client.outcome(hash, op);
    if (last.status !== "not_found") return last;
    await (deps.sleep ?? sleepMs)(1500);
  }
  return last;
}

type PendingRow = { entry_id: string; campaign_id: string; kind: string; tx_hash: string | null; created_at: Date };

async function markFailed(row: PendingRow, why: string) {
  await prisma.campaignLedgerEntry.updateMany({
    where: { entry_id: row.entry_id, status: LEDGER_PENDING },
    data: { status: LEDGER_FAILED, note: why.slice(0, 255) },
  });
}

/** Aplica el resultado confirmado de una fila pendiente. Idempotente: solo cambia filas `pending`. */
async function applySuccess(row: PendingRow, event: { tokens: bigint; bTokens: bigint }, deps: BlendDeps) {
  const amount = fromStroops(event.tokens);
  const bTokens = fromStroops(event.bTokens);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT campaign_id FROM Campaign WHERE campaign_id = ${row.campaign_id} FOR UPDATE`;
    const updated = await tx.campaignLedgerEntry.updateMany({
      where: { entry_id: row.entry_id, status: LEDGER_PENDING },
      data: {
        status: LEDGER_CONFIRMED,
        amount: row.kind === LEDGER_SUPPLY ? amount.neg() : amount,
        note: `Blend ${row.kind}: ${amount.toFixed(7)} USDC, ${bTokens.toFixed(7)} bTokens`,
      },
    });
    if (updated.count !== 1) return; // Otra corrida ya lo aplicó.

    if (row.kind === LEDGER_SUPPLY) {
      await tx.campaign.update({
        where: { campaign_id: row.campaign_id },
        data: { blend_pool_id: deps.config.poolId, blend_position_id: deps.client.wallet, blend_b_tokens: bTokens },
      });
      return;
    }

    // Withdraw: el rendimiento realizado = recibido − suministrado (puede ser negativo).
    const campaign = await tx.campaign.findUniqueOrThrow({
      where: { campaign_id: row.campaign_id },
      select: { blend_b_tokens: true, asset_code: true, asset_issuer: true, network: true },
    });
    const supplied = (await confirmedSum(row.campaign_id, LEDGER_SUPPLY, tx)).abs();
    await tx.campaignLedgerEntry.create({
      data: {
        campaign_id: row.campaign_id,
        kind: LEDGER_REALIZED_YIELD,
        amount: amount.sub(supplied),
        asset_code: campaign.asset_code,
        asset_issuer: campaign.asset_issuer,
        network: campaign.network,
        tx_hash: row.tx_hash,
        status: LEDGER_CONFIRMED,
        idempotency_key: `realized_yield:${row.campaign_id}`,
        note: `Recibido ${amount.toFixed(7)} − suministrado ${supplied.toFixed(7)}`,
      },
    });
    const left = (campaign.blend_b_tokens ?? new Prisma.Decimal(0)).sub(bTokens);
    await tx.campaign.update({
      where: { campaign_id: row.campaign_id },
      data: { blend_b_tokens: left.isNegative() ? new Prisma.Decimal(0) : left },
    });
  });
}

/**
 * Termina una fila `pending` de supply o withdraw según lo que diga la red. Nunca reenvía.
 * - éxito: la confirma con el monto del evento;
 * - falló: la marca `failed` (se puede reintentar);
 * - el RPC no la tiene: espera; pasada la gracia, si Horizon tampoco la conoce, `failed`;
 *   si Horizon sí la conoce, la deja pendiente para revisión manual (bloquea, no adivina).
 */
export async function settlePendingBlendEntry(row: PendingRow, deps: BlendDeps): Promise<"confirmed" | "failed" | "pending"> {
  if (!row.tx_hash) {
    await markFailed(row, "Fila pendiente sin hash");
    return "failed";
  }
  const op: PoolOp = row.kind === LEDGER_SUPPLY ? "supply" : "withdraw";
  const out = await deps.client.outcome(row.tx_hash, op);
  if (out.status === "success") {
    if (!out.event) {
      console.error(`[campaigns-blend] ${row.tx_hash} salió bien pero sin evento de ${op}; revisar a mano`);
      return "pending";
    }
    await applySuccess(row, out.event, deps);
    if (op === "withdraw") await (deps.reconcile ?? reconcileCampaign)(row.campaign_id);
    return "confirmed";
  }
  if (out.status === "failed") {
    await markFailed(row, `La transacción ${op} falló en la red`);
    return "failed";
  }
  const now = (deps.now ?? (() => new Date()))();
  if (now.getTime() - row.created_at.getTime() < PENDING_GRACE_MS) return "pending";
  if (await deps.client.existsOnHorizon(row.tx_hash)) {
    console.error(`[campaigns-blend] ${row.tx_hash} está en Horizon pero no en el RPC; revisar a mano`);
    return "pending";
  }
  await markFailed(row, `La transacción ${op} nunca entró a la red`);
  return "failed";
}

/**
 * Arma, guarda como pendiente y envía. `prepare` corre bajo el candado del campaign y decide si
 * todavía procede (y con qué fila); si no, no se envía nada.
 */
async function submitGuarded(
  campaignId: string,
  op: PoolOp,
  amount: bigint,
  prepare: (tx: Prisma.TransactionClient) => Promise<{ amount: Prisma.Decimal; asset_code: string; asset_issuer: string; network: string } | string>,
  deps: BlendDeps
): Promise<BlendStepResult> {
  let built: { hash: string; envelope: string };
  try {
    built = await deps.client.buildSubmit(op, amount);
  } catch (error) {
    // La simulación falló (p. ej. la wallet no tiene el USDC): no se guardó ni se envió nada.
    console.error(`[campaigns-blend] no se pudo armar el ${op} de ${campaignId}`, error);
    return { ok: false, status: 502, error: `No se pudo armar el ${op} de Blend.` };
  }
  const kind = op === "supply" ? LEDGER_SUPPLY : LEDGER_WITHDRAW;

  const created = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT campaign_id FROM Campaign WHERE campaign_id = ${campaignId} FOR UPDATE`;
    const plan = await prepare(tx);
    if (typeof plan === "string") return plan;
    return tx.campaignLedgerEntry.create({
      data: {
        campaign_id: campaignId,
        kind,
        amount: plan.amount,
        asset_code: plan.asset_code,
        asset_issuer: plan.asset_issuer,
        network: plan.network,
        tx_hash: built.hash,
        status: LEDGER_PENDING,
        idempotency_key: `${kind}:${built.hash}`,
        note: `Blend ${op} enviado`,
      },
      select: { entry_id: true, campaign_id: true, kind: true, tx_hash: true, created_at: true },
    });
  });
  if (typeof created === "string") return { ok: true, action: "skipped", reason: created };

  if ((await deps.client.send(built.envelope)) === "rejected") {
    await markFailed(created, `La red rechazó el ${op}`);
    return { ok: false, status: 502, error: `La red rechazó el ${op}.`, tx_hash: built.hash };
  }
  const out = await waitOutcome(built.hash, op, deps);
  if (out.status === "failed") {
    await markFailed(created, `La transacción ${op} falló en la red`);
    return { ok: false, status: 502, error: `El ${op} falló en la red.`, tx_hash: built.hash };
  }
  if (out.status === "not_found" || !out.event) {
    if (out.status === "success") console.error(`[campaigns-blend] ${built.hash} sin evento de ${op}; revisar a mano`);
    return { ok: true, action: "pending", tx_hash: built.hash };
  }
  await applySuccess(created, out.event, deps);
  if (op === "withdraw") await (deps.reconcile ?? reconcileCampaign)(campaignId);
  return {
    ok: true,
    action: op === "supply" ? "supplied" : "withdrawn",
    tx_hash: built.hash,
    amount: fromStroops(out.event.tokens).toFixed(7),
    b_tokens: fromStroops(out.event.bTokens).toFixed(7),
  };
}

/** Tarjeta #4: deposita el principal de un campaign activo en el pool de Blend. */
export async function supplyCampaignToBlend(campaignId: string, deps: BlendDeps): Promise<BlendStepResult> {
  const today = todayKey((deps.now ?? (() => new Date()))());
  const why = (c: CampaignForBlend | null): string | null => {
    if (!c) return "no existe";
    if (c.status !== CAMPAIGN_ACTIVE) return `está ${c.status}`;
    if (c.end_day < today) return "ya terminó";
    if (!sameAssetAsPool(c, deps.config)) return "su USDC no es el del pool de Blend";
    return null;
  };

  const campaign = await prisma.campaign.findUnique({ where: { campaign_id: campaignId }, select: campaignForBlendSelect });
  const early = why(campaign);
  if (early || !campaign) return { ok: true, action: "skipped", reason: `El campaign ${early}.` };
  if (await hasActiveRow(campaignId, LEDGER_SUPPLY)) return { ok: true, action: "skipped", reason: "El campaign ya tiene su supply." };
  const principal = await confirmedSum(campaignId, LEDGER_DEPOSIT);
  if (!principal.gt(0)) return { ok: true, action: "skipped", reason: "El campaign no tiene depósitos confirmados." };

  return submitGuarded(
    campaignId,
    "supply",
    toStroops(principal),
    async (tx) => {
      const c = await tx.campaign.findUnique({ where: { campaign_id: campaignId }, select: campaignForBlendSelect });
      const late = why(c);
      if (late || !c) return `El campaign ${late}.`;
      if (await hasActiveRow(campaignId, LEDGER_SUPPLY, tx)) return "El campaign ya tiene su supply.";
      return { amount: principal.neg(), asset_code: c.asset_code, asset_issuer: c.asset_issuer, network: c.network };
    },
    deps
  );
}

/** Tarjeta #5: al terminar el campaign retira sus bTokens del pool y pasa lo recibido al ledger. */
export async function withdrawCampaignFromBlend(campaignId: string, deps: BlendDeps): Promise<BlendStepResult> {
  const today = todayKey((deps.now ?? (() => new Date()))());
  const why = (c: CampaignForBlend | null): string | null => {
    if (!c) return "no existe";
    if (!(WITHDRAWABLE_STATUSES as readonly string[]).includes(c.status)) return `está ${c.status}`;
    if (today <= c.end_day) return `termina el ${c.end_day}`;
    if (!c.blend_b_tokens || !c.blend_b_tokens.gt(0)) return "no tiene posición en Blend";
    return null;
  };

  const campaign = await prisma.campaign.findUnique({ where: { campaign_id: campaignId }, select: campaignForBlendSelect });
  const early = why(campaign);
  if (early || !campaign?.blend_b_tokens) return { ok: true, action: "skipped", reason: `El campaign ${early}.` };
  if (await hasActiveRow(campaignId, LEDGER_WITHDRAW)) return { ok: true, action: "skipped", reason: "El campaign ya tiene su withdraw." };

  // Retira solo la parte de este campaign: sus bTokens al b_rate de ahora (hacia abajo).
  // El b_rate solo sube, así que al ejecutarse se queman como mucho esos bTokens.
  const bRate = await deps.client.readBRate();
  const amount = (toStroops(campaign.blend_b_tokens) * bRate) / B_RATE_SCALAR;
  if (amount <= BigInt(0)) return { ok: false, status: 409, error: "La posición del campaign vale 0." };

  return submitGuarded(
    campaignId,
    "withdraw",
    amount,
    async (tx) => {
      const c = await tx.campaign.findUnique({ where: { campaign_id: campaignId }, select: campaignForBlendSelect });
      const late = why(c);
      if (late || !c) return `El campaign ${late}.`;
      if (await hasActiveRow(campaignId, LEDGER_WITHDRAW, tx)) return "El campaign ya tiene su withdraw.";
      return { amount: fromStroops(amount), asset_code: c.asset_code, asset_issuer: c.asset_issuer, network: c.network };
    },
    deps
  );
}

export type BlendJobResult = {
  pending: { confirmed: number; failed: number; still_pending: number };
  supplied: number;
  withdrawn: number;
  skipped: number;
  errors: number;
};

/**
 * Una corrida del job: primero termina lo pendiente, luego hace supply de los activos y withdraw
 * de los terminados. En serie: todas las transacciones salen de la misma cuenta (secuencia).
 */
export async function runCampaignBlendJob(deps: BlendDeps): Promise<BlendJobResult> {
  const result: BlendJobResult = { pending: { confirmed: 0, failed: 0, still_pending: 0 }, supplied: 0, withdrawn: 0, skipped: 0, errors: 0 };
  const today = todayKey((deps.now ?? (() => new Date()))());

  const pending = await prisma.campaignLedgerEntry.findMany({
    where: { kind: { in: [LEDGER_SUPPLY, LEDGER_WITHDRAW] }, status: LEDGER_PENDING },
    select: { entry_id: true, campaign_id: true, kind: true, tx_hash: true, created_at: true },
    orderBy: { created_at: "asc" },
    take: 50,
  });
  for (const row of pending) {
    try {
      const r = await settlePendingBlendEntry(row, deps);
      if (r === "confirmed") result.pending.confirmed += 1;
      else if (r === "failed") result.pending.failed += 1;
      else result.pending.still_pending += 1;
    } catch (error) {
      result.errors += 1;
      console.error(`[campaigns-blend] no se pudo revisar ${row.tx_hash}`, error);
    }
  }

  const [toSupply, toWithdraw] = await Promise.all([
    prisma.campaign.findMany({
      where: {
        status: CAMPAIGN_ACTIVE,
        end_day: { gte: today },
        blend_b_tokens: null,
        ledger_entries: { none: { kind: LEDGER_SUPPLY, status: ACTIVE_ROWS } },
      },
      select: { campaign_id: true },
      take: 50,
    }),
    prisma.campaign.findMany({
      where: {
        status: { in: [...WITHDRAWABLE_STATUSES] },
        end_day: { lt: today },
        blend_b_tokens: { gt: 0 },
        ledger_entries: { none: { kind: LEDGER_WITHDRAW, status: ACTIVE_ROWS } },
      },
      select: { campaign_id: true },
      take: 50,
    }),
  ]);

  const run = async (ids: { campaign_id: string }[], step: typeof supplyCampaignToBlend, done: "supplied" | "withdrawn") => {
    for (const { campaign_id } of ids) {
      try {
        const r = await step(campaign_id, deps);
        if (r.ok && r.action === done) result[done] += 1;
        else if (r.ok && r.action === "pending") result.pending.still_pending += 1;
        else if (r.ok) result.skipped += 1;
        else {
          result.errors += 1;
          console.error(`[campaigns-blend] ${done} ${campaign_id}: ${r.error}`);
        }
      } catch (error) {
        result.errors += 1;
        console.error(`[campaigns-blend] ${done} ${campaign_id} falló`, error);
      }
    }
  };
  await run(toSupply, supplyCampaignToBlend, "supplied");
  await run(toWithdraw, withdrawCampaignFromBlend, "withdrawn");
  return result;
}
