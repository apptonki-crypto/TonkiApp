/**
 * Pagos on-chain de un campaign (tarjeta #6): recompensas a los clientes del snapshot aprobado y
 * rendimiento neto positivo al comercio, en el USDC del campaign, desde la wallet de campaigns.
 *
 * Nunca paga dos veces:
 *   1. `prepareCampaignPayouts` crea una fila `CampaignPayout` por destinatario a partir del
 *      snapshot aprobado (llave única por entry / por comercio). Repetirlo no crea más.
 *   2. Para enviar uno se firma la transacción (con vencimiento de 60 s) y su hash se guarda con
 *      `status = sent` en un UPDATE condicional (`pending` y sin hash): si dos corridas compiten,
 *      solo una lo toma, y solo esa lo envía.
 *   3. Si el resultado no se sabe (timeout, error de red, rechazo), la fila sigue `sent`. Solo se
 *      vuelve a `pending` cuando Horizon dice que esa transacción falló en un ledger, o cuando
 *      Horizon ya ingirió ledgers posteriores a su vencimiento y sigue sin aparecer. El reloj local
 *      no basta: con Horizon atrasado, la transacción pudo entrar y todavía no verse.
 *   4. Al confirmarse, la fila pasa a `confirmed`, se escribe `payout_customer`/`payout_merchant`
 *      (−monto) en el ledger y, cuando ya no queda ninguno, el campaign pasa a `paid`.
 *
 * Antes de crear o enviar se llama `assertDistributionAuthorized` (regla de Backend 2).
 */
import { Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

import { Prisma } from "src/generated/prisma/client";
import prisma from "src/lib/db";
import { readCampaignWalletSigner } from "src/lib/campaigns/blend";
import { assertDistributionAuthorized } from "src/lib/campaigns/distribution";
import { checkDestinationAccount, type DestinationCheck } from "src/lib/charges/settlement/horizon";
import { readHorizonUrl } from "src/lib/charges/settlement/config";

export const PAYOUT_PENDING = "pending";
export const PAYOUT_SENT = "sent";
export const PAYOUT_CONFIRMED = "confirmed";
export const CAMPAIGN_APPROVED = "approved";
export const CAMPAIGN_PAID = "paid";
/** Vencimiento de cada transacción de pago. */
export const PAYOUT_TX_TIMEOUT_SECONDS = 60;
/** Margen desde el envío para darla por vencida. Se mide también contra el último ledger de Horizon. */
export const PAYOUT_EXPIRED_AFTER_MS = (PAYOUT_TX_TIMEOUT_SECONDS + 120) * 1000;
/** Pagos enviados por corrida del job (cada uno espera su ledger, ~5 s). */
export const PAYOUTS_PER_RUN = 25;

export type PayoutAsset = { code: string; issuer: string };
export type SubmitResult = "success" | "failed" | "unknown";
export type LookupResult = "success" | "failed" | "not_found";

/** Lo que el job necesita de la red. Se inyecta en las pruebas. */
export interface PayoutSender {
  wallet: string;
  checkDestination(address: string, asset: PayoutAsset): Promise<DestinationCheck>;
  /** Firma (no envía) un pago con vencimiento. */
  build(p: { destination: string; amount: string; asset: PayoutAsset; memo: string }): Promise<{ hash: string; envelope: string }>;
  submit(envelope: string): Promise<{ result: SubmitResult; error?: string }>;
  lookup(hash: string): Promise<LookupResult>;
  /** Cierre del último ledger que Horizon ya ingirió: hasta ahí llega lo que `lookup` puede ver. */
  latestLedgerClosedAt(): Promise<Date>;
}

export type PayoutDeps = { sender: PayoutSender; now?: () => Date };

const passphraseFor = (network: string) => (network === "mainnet" ? Networks.PUBLIC : Networks.TESTNET);

/** Sender real: Horizon de la red y la wallet de campaigns como firmante. */
export function createHorizonPayoutSender(network: string, signer: Keypair, horizonUrl = readHorizonUrl(network === "mainnet" ? "mainnet" : "testnet")): PayoutSender {
  const server = new Horizon.Server(horizonUrl);
  const passphrase = passphraseFor(network);
  return {
    wallet: signer.publicKey(),
    checkDestination: (address, asset) =>
      checkDestinationAccount(horizonUrl, address, {
        type: asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
        code: asset.code,
        issuer: asset.issuer,
      }),
    async build({ destination, amount, asset, memo }) {
      const account = await server.loadAccount(signer.publicKey());
      const tx = new TransactionBuilder(account, { fee: "10000", networkPassphrase: passphrase })
        .addOperation(Operation.payment({ destination, asset: new Asset(asset.code, asset.issuer), amount }))
        .addMemo(Memo.text(memo))
        .setTimeout(PAYOUT_TX_TIMEOUT_SECONDS)
        .build();
      tx.sign(signer);
      return { hash: tx.hash().toString("hex"), envelope: tx.toEnvelope().toXDR("base64") };
    },
    async submit(envelope) {
      try {
        const tx = TransactionBuilder.fromXDR(envelope, passphrase);
        const r = await server.submitTransaction(tx);
        return { result: r.successful === false ? "failed" : "success" };
      } catch (error) {
        // 400 con códigos de resultado o timeout: no se adivina; lo resuelve `lookup` después.
        const codes = (error as { response?: { data?: { extras?: { result_codes?: unknown } } } }).response?.data?.extras?.result_codes;
        return { result: "unknown", error: codes ? JSON.stringify(codes) : String((error as Error)?.message ?? error) };
      }
    },
    async lookup(hash) {
      try {
        const r = await server.transactions().transaction(hash).call();
        return r.successful ? "success" : "failed";
      } catch (error) {
        if ((error as { response?: { status?: number } }).response?.status === 404) return "not_found";
        throw error;
      }
    },
    async latestLedgerClosedAt() {
      const { records } = await server.ledgers().order("desc").limit(1).call();
      const closedAt = new Date(records[0]?.closed_at ?? NaN);
      if (Number.isNaN(closedAt.getTime())) throw new Error("Horizon no devolvió su último ledger");
      return closedAt;
    },
  };
}

/** Dependencias reales para la red de los campaigns; nulas si la wallet no puede firmar. */
export function defaultPayoutDeps(network = process.env.NEXT_PUBLIC_POLLAR_NETWORK?.trim() || "testnet"): PayoutDeps | null {
  const signer = readCampaignWalletSigner();
  return signer ? { sender: createHorizonPayoutSender(network, signer) } : null;
}

export const payoutKey = (kind: "customer" | "merchant", id: string) => `payout:${kind}:${id}`;
export const payoutMemo = (type: string) => (type === "merchant" ? "Tonki rendimiento" : "Tonki recompensa");

export type PrepareResult =
  | { ok: true; created: number; existing: number; paid: boolean }
  | { ok: false; status: number; error: string };

/**
 * Crea los pagos del campaign desde su snapshot aprobado. Idempotente: si ya existen, no crea.
 * Sin nada que pagar (todo en 0), el campaign pasa directo a `paid`.
 */
export async function prepareCampaignPayouts(campaignId: string): Promise<PrepareResult> {
  const auth = await assertDistributionAuthorized(campaignId);
  if (!auth.ok) return auth;

  return prisma.$transaction(async (tx): Promise<PrepareResult> => {
    await tx.$queryRaw`SELECT campaign_id FROM Campaign WHERE campaign_id = ${campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findUniqueOrThrow({
      where: { campaign_id: campaignId },
      select: {
        status: true,
        merchant_wallet: true,
        asset_code: true,
        asset_issuer: true,
        reconciliation: { select: { actual_amount: true } },
        snapshot: {
          select: {
            snapshot_id: true,
            merchant_amount: true,
            entries: { select: { entry_id: true, user_id: true, wallet_address: true, amount: true } },
          },
        },
        _count: { select: { payouts: true } },
      },
    });
    if (campaign.status !== CAMPAIGN_APPROVED) return { ok: false, status: 409, error: `El campaign está ${campaign.status}.` };
    if (campaign._count.payouts > 0) return { ok: true, created: 0, existing: campaign._count.payouts, paid: false };
    const snap = campaign.snapshot;
    if (!snap || snap.snapshot_id !== auth.snapshotId) return { ok: false, status: 409, error: "El snapshot cambió." };

    const base = { campaign_id: campaignId, asset_code: campaign.asset_code, asset_issuer: campaign.asset_issuer, status: PAYOUT_PENDING };
    const rows: Prisma.CampaignPayoutCreateManyInput[] = snap.entries
      .filter((e) => e.amount.gt(0))
      .map((e) => ({
        ...base,
        snapshot_entry_id: e.entry_id,
        recipient_type: "customer",
        user_id: e.user_id,
        wallet_address: e.wallet_address,
        amount: e.amount,
        idempotency_key: payoutKey("customer", e.entry_id),
      }));
    if (snap.merchant_amount.gt(0)) {
      rows.push({
        ...base,
        recipient_type: "merchant",
        wallet_address: campaign.merchant_wallet,
        amount: snap.merchant_amount,
        idempotency_key: payoutKey("merchant", campaignId),
      });
    }

    // Nunca se reparte más de lo que realmente se retiró de Blend.
    const total = rows.reduce((acc, r) => acc.plus(r.amount as Prisma.Decimal), new Prisma.Decimal(0));
    const actual = campaign.reconciliation?.actual_amount ?? new Prisma.Decimal(0);
    if (total.gt(actual)) {
      return { ok: false, status: 409, error: `Los pagos (${total.toFixed(7)}) superan lo retirado (${actual.toFixed(7)}).` };
    }

    if (rows.length === 0) {
      await tx.campaign.update({ where: { campaign_id: campaignId }, data: { status: CAMPAIGN_PAID } });
      return { ok: true, created: 0, existing: 0, paid: true };
    }
    await tx.campaignPayout.createMany({ data: rows, skipDuplicates: true });
    return { ok: true, created: rows.length, existing: 0, paid: false };
  });
}

type PayoutRow = {
  payout_id: string;
  campaign_id: string;
  recipient_type: string;
  wallet_address: string;
  amount: Prisma.Decimal;
  asset_code: string;
  asset_issuer: string | null;
  tx_hash: string | null;
  updated_at: Date;
};

const payoutSelect = {
  payout_id: true,
  campaign_id: true,
  recipient_type: true,
  wallet_address: true,
  amount: true,
  asset_code: true,
  asset_issuer: true,
  tx_hash: true,
  updated_at: true,
} as const;

/** Confirma un pago ya visto en la red. Idempotente: solo cambia filas `sent` con ese hash. */
async function confirmPayout(row: PayoutRow & { tx_hash: string }): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT campaign_id FROM Campaign WHERE campaign_id = ${row.campaign_id} FOR UPDATE`;
    const done = await tx.campaignPayout.updateMany({
      where: { payout_id: row.payout_id, status: PAYOUT_SENT, tx_hash: row.tx_hash },
      data: { status: PAYOUT_CONFIRMED, last_error: null },
    });
    if (done.count !== 1) return false;
    const campaign = await tx.campaign.findUniqueOrThrow({ where: { campaign_id: row.campaign_id }, select: { network: true } });
    await tx.campaignLedgerEntry.create({
      data: {
        campaign_id: row.campaign_id,
        kind: row.recipient_type === "merchant" ? "payout_merchant" : "payout_customer",
        amount: row.amount.neg(),
        asset_code: row.asset_code,
        asset_issuer: row.asset_issuer,
        network: campaign.network,
        tx_hash: row.tx_hash,
        status: "confirmed",
        idempotency_key: `payout:${row.payout_id}`,
        note: `Pago a ${row.wallet_address}`,
      },
    });
    const left = await tx.campaignPayout.count({ where: { campaign_id: row.campaign_id, status: { not: PAYOUT_CONFIRMED } } });
    if (left === 0) {
      await tx.campaign.updateMany({ where: { campaign_id: row.campaign_id, status: CAMPAIGN_APPROVED }, data: { status: CAMPAIGN_PAID } });
    }
    return true;
  });
}

/** Devuelve a `pending` un envío que ya no puede entrar a la red. */
async function releasePayout(row: PayoutRow, why: string) {
  await prisma.campaignPayout.updateMany({
    where: { payout_id: row.payout_id, status: PAYOUT_SENT, tx_hash: row.tx_hash },
    data: { status: PAYOUT_PENDING, tx_hash: null, last_error: why.slice(0, 500) },
  });
}

/**
 * Resuelve un pago `sent` según Horizon. Nunca reenvía.
 * éxito → confirmed; falló en un ledger → pending; no aparece y Horizon ya pasó su vencimiento →
 * pending; si no, espera.
 */
export async function settleSentPayout(row: PayoutRow, deps: PayoutDeps): Promise<"confirmed" | "released" | "waiting"> {
  if (!row.tx_hash) {
    await prisma.campaignPayout.updateMany({ where: { payout_id: row.payout_id, status: PAYOUT_SENT, tx_hash: null }, data: { status: PAYOUT_PENDING } });
    return "released";
  }
  let seen = await deps.sender.lookup(row.tx_hash);
  if (seen === "not_found") {
    const expiredAt = row.updated_at.getTime() + PAYOUT_EXPIRED_AFTER_MS;
    const now = (deps.now ?? (() => new Date()))();
    if (now.getTime() < expiredAt) return "waiting";
    // Horizon atrasado: la transacción pudo entrar y todavía no verse. Liberarla pagaría doble.
    if ((await deps.sender.latestLedgerClosedAt()).getTime() < expiredAt) return "waiting";
    // Pudo ingerirse entre la primera búsqueda y la lectura del ledger.
    seen = await deps.sender.lookup(row.tx_hash);
  }
  if (seen === "success") {
    await confirmPayout({ ...row, tx_hash: row.tx_hash });
    return "confirmed";
  }
  if (seen === "failed") {
    await releasePayout(row, "La transacción falló en la red");
    return "released";
  }
  await releasePayout(row, "La transacción venció sin entrar a la red");
  return "released";
}

/**
 * Anota por qué un pago `pending` no salió y lo manda atrás en la fila (el job ordena por
 * `attempts`). Sin esto, los que no se pueden pagar ocuparían siempre el lote y nadie más cobraría.
 */
async function postponePayout(payoutId: string, why: string) {
  await prisma.campaignPayout.updateMany({
    where: { payout_id: payoutId, status: PAYOUT_PENDING },
    data: { attempts: { increment: 1 }, last_error: why.slice(0, 500) },
  });
}

export type SendResult = "confirmed" | "sent" | "taken" | "blocked" | "unavailable";

/** Envía un pago `pending`: revisa destino, firma, lo marca `sent` (si nadie lo tomó) y lo envía. */
export async function sendPayout(row: PayoutRow, deps: PayoutDeps): Promise<{ result: SendResult; detail?: string }> {
  if (!row.asset_issuer) {
    await postponePayout(row.payout_id, "Activo sin emisor");
    return { result: "blocked", detail: "Activo sin emisor" };
  }
  const asset = { code: row.asset_code, issuer: row.asset_issuer };

  const dest = await deps.sender.checkDestination(row.wallet_address, asset);
  if (dest === "unavailable") {
    await postponePayout(row.payout_id, "Horizon no respondió");
    return { result: "unavailable", detail: "Horizon no respondió" };
  }
  if (dest !== "ok") {
    const why = dest === "missing" ? "La wallet no existe en la red" : `La wallet no tiene línea de confianza para ${asset.code}`;
    await postponePayout(row.payout_id, why);
    return { result: "blocked", detail: why };
  }

  const built = await deps.sender.build({
    destination: row.wallet_address,
    amount: row.amount.toFixed(7),
    asset,
    memo: payoutMemo(row.recipient_type),
  });
  const taken = await prisma.campaignPayout.updateMany({
    where: { payout_id: row.payout_id, status: PAYOUT_PENDING, tx_hash: null },
    data: { status: PAYOUT_SENT, tx_hash: built.hash, attempts: { increment: 1 }, last_error: null },
  });
  if (taken.count !== 1) return { result: "taken" };

  const sent = await deps.sender.submit(built.envelope);
  if (sent.error) {
    await prisma.campaignPayout.updateMany({ where: { payout_id: row.payout_id, tx_hash: built.hash }, data: { last_error: sent.error.slice(0, 500) } });
  }
  if (sent.result === "success") {
    await confirmPayout({ ...row, tx_hash: built.hash });
    return { result: "confirmed" };
  }
  // Fallido o desconocido: queda `sent`; `settleSentPayout` decide con Horizon cuando ya no pueda entrar.
  return { result: "sent", detail: sent.error };
}

/** Verifica que el pago coincida con el snapshot aprobado (monto y wallet). */
async function payoutMatchesSnapshot(payoutId: string): Promise<boolean> {
  const p = await prisma.campaignPayout.findUnique({
    where: { payout_id: payoutId },
    select: {
      recipient_type: true,
      wallet_address: true,
      amount: true,
      snapshot_entry: { select: { wallet_address: true, amount: true } },
      campaign: { select: { merchant_wallet: true, snapshot: { select: { merchant_amount: true } } } },
    },
  });
  if (!p) return false;
  if (p.recipient_type === "merchant") {
    return p.wallet_address === p.campaign.merchant_wallet && !!p.campaign.snapshot && p.amount.eq(p.campaign.snapshot.merchant_amount);
  }
  return !!p.snapshot_entry && p.wallet_address === p.snapshot_entry.wallet_address && p.amount.eq(p.snapshot_entry.amount);
}

export type PayoutJobResult = {
  prepared: number;
  confirmed: number;
  sent: number;
  released: number;
  waiting: number;
  blocked: number;
  errors: number;
};

/**
 * Una corrida: resuelve los `sent`, prepara los campaigns aprobados sin pagos y envía pendientes.
 * En serie: todos salen de la misma cuenta (secuencia).
 */
export async function runCampaignPayoutJob(deps: PayoutDeps): Promise<PayoutJobResult> {
  const r: PayoutJobResult = { prepared: 0, confirmed: 0, sent: 0, released: 0, waiting: 0, blocked: 0, errors: 0 };

  const inFlight = await prisma.campaignPayout.findMany({ where: { status: PAYOUT_SENT }, select: payoutSelect, take: 100 });
  for (const row of inFlight) {
    try {
      const s = await settleSentPayout(row, deps);
      r[s] += 1;
    } catch (error) {
      r.errors += 1;
      console.error(`[campaigns-payouts] no se pudo revisar ${row.tx_hash}`, error);
    }
  }

  const toPrepare = await prisma.campaign.findMany({
    where: { status: CAMPAIGN_APPROVED, payouts: { none: {} } },
    select: { campaign_id: true },
    take: 20,
  });
  for (const { campaign_id } of toPrepare) {
    try {
      const p = await prepareCampaignPayouts(campaign_id);
      if (p.ok) {
        if (p.created > 0 || p.paid) r.prepared += 1;
      }
      else {
        r.blocked += 1;
        console.warn(`[campaigns-payouts] ${campaign_id} no se prepara: ${p.error}`);
      }
    } catch (error) {
      r.errors += 1;
      console.error(`[campaigns-payouts] no se pudo preparar ${campaign_id}`, error);
    }
  }

  const pending = await prisma.campaignPayout.findMany({
    where: { status: PAYOUT_PENDING, campaign: { status: CAMPAIGN_APPROVED } },
    select: payoutSelect,
    orderBy: [{ attempts: "asc" }, { created_at: "asc" }],
    take: PAYOUTS_PER_RUN,
  });
  /** Motivo por el que el campaign no puede pagar; nulo si está autorizado. */
  const denied = new Map<string, string | null>();
  for (const row of pending) {
    try {
      if (!denied.has(row.campaign_id)) {
        const auth = await assertDistributionAuthorized(row.campaign_id);
        if (!auth.ok) console.warn(`[campaigns-payouts] ${row.campaign_id}: ${auth.error}`);
        denied.set(row.campaign_id, auth.ok ? null : auth.error);
      }
      const why = denied.get(row.campaign_id) ?? ((await payoutMatchesSnapshot(row.payout_id)) ? null : "El pago no coincide con el snapshot aprobado");
      if (why) {
        await postponePayout(row.payout_id, why);
        r.blocked += 1;
        continue;
      }
      const s = await sendPayout(row, deps);
      if (s.result === "confirmed") r.confirmed += 1;
      else if (s.result === "sent") r.sent += 1;
      else if (s.result === "blocked") r.blocked += 1;
      else if (s.result === "unavailable") r.errors += 1;
    } catch (error) {
      r.errors += 1;
      console.error(`[campaigns-payouts] no se pudo pagar ${row.payout_id}`, error);
      // Si ya se había marcado `sent`, esto no la toca: la resuelve `settleSentPayout`.
      await postponePayout(row.payout_id, String((error as Error)?.message ?? error)).catch((e: unknown) =>
        console.error(`[campaigns-payouts] no se pudo posponer ${row.payout_id}`, e)
      );
    }
  }
  return r;
}

const EXPLORERS: Record<string, string> = {
  testnet: "https://stellar.expert/explorer/testnet",
  mainnet: "https://stellar.expert/explorer/public",
};

export type PayoutReceipt = {
  payout_id: string;
  recipient_type: string;
  wallet_address: string;
  amount: string;
  asset_code: string;
  status: string;
  tx_hash: string | null;
  explorer_url: string | null;
  attempts: number;
  last_error: string | null;
};

/** Recibos de los pagos de un campaign, para el comercio dueño. Nulo si no es suyo. */
export async function listCampaignPayouts(campaignId: string, adminId: string) {
  const campaign = await prisma.campaign.findUnique({
    where: { campaign_id: campaignId },
    select: {
      admin_id: true,
      status: true,
      network: true,
      payouts: {
        orderBy: [{ recipient_type: "asc" }, { created_at: "asc" }],
        select: {
          payout_id: true,
          recipient_type: true,
          wallet_address: true,
          amount: true,
          asset_code: true,
          status: true,
          tx_hash: true,
          attempts: true,
          last_error: true,
        },
      },
    },
  });
  if (!campaign || campaign.admin_id !== adminId) return null;
  const base = process.env.STELLAR_EXPLORER_URL?.trim() || EXPLORERS[campaign.network] || EXPLORERS.testnet;
  const payouts: PayoutReceipt[] = campaign.payouts.map((p) => ({
    ...p,
    amount: p.amount.toFixed(7),
    // Solo los confirmados tienen recibo: un `sent` todavía puede no existir en la red.
    explorer_url: p.status === PAYOUT_CONFIRMED && p.tx_hash ? `${base}/tx/${p.tx_hash}` : null,
  }));
  return { campaign_status: campaign.status, payouts };
}
