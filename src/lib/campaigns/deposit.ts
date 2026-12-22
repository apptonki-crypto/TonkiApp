/**
 * Fondeo del campaign con USDC (tarjeta #3 del sprint Instaward).
 *
 * El negocio transfiere el presupuesto a la wallet de campaigns de Tonki
 * (`CAMPAIGN_WALLET_ADDRESS`) con el memo de su campaign. Detectar el depósito = verificarlo en
 * Horizon y escribirlo en el ledger como `deposit` confirmado, con red y hash. Lo dispara el
 * negocio mandando el hash (`POST .../deposits`) o el job que revisa la wallet
 * (`/api/internal/campaigns/deposits`); los dos pasan por `recordCampaignDeposit`.
 *
 * Garantías:
 * - Una transacción cuenta una sola vez en todo el sistema: `idempotency_key = deposit:<hash>` es
 *   único en la BD, así que dos detecciones a la vez dejan una fila.
 * - Solo cuenta lo que llegó a la wallet de campaigns, con el memo del campaign y del mismo USDC
 *   (código y emisor). Un USDC de otro emisor no es el mismo dinero.
 * - Se permiten depósitos parciales. Al cubrir el presupuesto, `awaiting_funding → active`.
 */
import { createHash } from "node:crypto";

import { Prisma } from "src/generated/prisma/client";
import prisma from "src/lib/db";
import {
  readHorizonUrl,
  STELLAR_ACCOUNT_PATTERN,
  TX_HASH_PATTERN,
  type SettlementAsset,
} from "src/lib/charges/settlement/config";
import { verifyPaymentOnChain } from "src/lib/charges/settlement/horizon";
import {
  CAMPAIGN_ACTIVE,
  CAMPAIGN_AWAITING_FUNDING,
  LEDGER_CONFIRMED,
  LEDGER_DEPOSIT,
} from "src/lib/campaigns/config";

/** Memo de texto: 4 + 24 = 28 bytes, el máximo de Stellar. */
export const CAMPAIGN_DEPOSIT_MEMO_PREFIX = "cmp-";
/** Estados en los que el campaign acepta fondeo. */
export const CAMPAIGN_DEPOSITABLE = [CAMPAIGN_AWAITING_FUNDING, CAMPAIGN_ACTIVE] as const;
const MIN_DEPOSIT = new Prisma.Decimal("0.0000001");

/** Memo del campaign. Determinista: no necesita columna y no se puede adivinar sin el id. */
export function campaignDepositMemo(campaignId: string): string {
  const digest = createHash("sha256").update(`campaign-deposit:${campaignId}`).digest("hex");
  return `${CAMPAIGN_DEPOSIT_MEMO_PREFIX}${digest.slice(0, 24)}`;
}

/** Wallet G... de Tonki que recibe el presupuesto de los campaigns. Nula si falta o no es válida. */
export function readCampaignDepositWallet(env: Record<string, string | undefined> = process.env): string | null {
  const wallet = env.CAMPAIGN_WALLET_ADDRESS?.trim() ?? "";
  return STELLAR_ACCOUNT_PATTERN.test(wallet) ? wallet : null;
}

export function depositKey(txHash: string): string {
  return `deposit:${txHash}`;
}

function campaignAsset(code: string, issuer: string): SettlementAsset {
  return { type: code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12", code, issuer };
}

export type DepositInstructions = {
  destination: string;
  memo: string;
  asset_code: string;
  asset_issuer: string;
  network: string;
  budget: string;
  deposited: string;
  missing: string;
  status: string;
};

export type RecordDepositResult =
  | {
      ok: true;
      /** false si esa transacción ya estaba registrada en este campaign. */
      recorded: boolean;
      amount: string;
      tx_hash: string;
      network: string;
      deposited: string;
      missing: string;
      status: string;
    }
  | { ok: false; status: number; error: string; retry?: boolean };

const REASON_MESSAGE = {
  failed: "La transferencia falló en la red.",
  memo_mismatch: "La transferencia no trae el memo de este campaign.",
  no_matching_payment: "La transferencia no envió el USDC del campaign a la wallet de Tonki.",
  underpaid: "La transferencia no trae monto.",
} as const;

type DepositDeps = {
  verify?: typeof verifyPaymentOnChain;
  horizonUrl?: string;
  wallet?: string | null;
};

type FundingRow = {
  campaign_id: string;
  budget_amount: Prisma.Decimal;
  asset_code: string;
  asset_issuer: string;
  network: string;
  status: string;
};

async function sumDeposits(
  db: Pick<typeof prisma, "campaignLedgerEntry">,
  c: Pick<FundingRow, "campaign_id" | "asset_code" | "asset_issuer">
): Promise<Prisma.Decimal> {
  const agg = await db.campaignLedgerEntry.aggregate({
    where: {
      campaign_id: c.campaign_id,
      kind: LEDGER_DEPOSIT,
      status: LEDGER_CONFIRMED,
      asset_code: c.asset_code,
      asset_issuer: c.asset_issuer,
    },
    _sum: { amount: true },
  });
  return agg._sum.amount ?? new Prisma.Decimal(0);
}

function missingOf(budget: Prisma.Decimal, deposited: Prisma.Decimal): Prisma.Decimal {
  const m = budget.sub(deposited);
  return m.isNegative() ? new Prisma.Decimal(0) : m;
}

/** A dónde y con qué memo depositar. Nulo si el campaign no existe o es de otro negocio. */
export async function getDepositInstructions(
  adminId: string,
  campaignId: string,
  deps: Pick<DepositDeps, "wallet"> = {}
): Promise<DepositInstructions | { error: string; status: number } | null> {
  const c = await prisma.campaign.findFirst({
    where: { campaign_id: campaignId, admin_id: adminId },
    select: { campaign_id: true, budget_amount: true, asset_code: true, asset_issuer: true, network: true, status: true },
  });
  if (!c) return null;
  const wallet = deps.wallet === undefined ? readCampaignDepositWallet() : deps.wallet;
  if (!wallet) return { error: "El fondeo de campaigns no está configurado.", status: 503 };
  const deposited = await sumDeposits(prisma, c);
  return {
    destination: wallet,
    memo: campaignDepositMemo(c.campaign_id),
    asset_code: c.asset_code,
    asset_issuer: c.asset_issuer,
    network: c.network,
    budget: c.budget_amount.toFixed(7),
    deposited: deposited.toFixed(7),
    missing: missingOf(c.budget_amount, deposited).toFixed(7),
    status: c.status,
  };
}

/**
 * Verifica en Horizon una transferencia y la registra como depósito del campaign.
 * `adminId` limita a campaigns del negocio; el job pasa `null`. Nunca confía en el cliente:
 * monto, activo, destino y memo salen de la red.
 */
export async function recordCampaignDeposit(
  adminId: string | null,
  campaignId: string,
  txHash: string | null,
  deps: DepositDeps = {}
): Promise<RecordDepositResult> {
  const hash = (txHash?.trim() ?? "").toLowerCase();
  if (!TX_HASH_PATTERN.test(hash)) return { ok: false, status: 400, error: "Falta el hash de la transferencia." };

  const campaign = await prisma.campaign.findFirst({
    where: adminId ? { campaign_id: campaignId, admin_id: adminId } : { campaign_id: campaignId },
    select: { campaign_id: true, budget_amount: true, asset_code: true, asset_issuer: true, network: true, status: true },
  });
  if (!campaign) return { ok: false, status: 404, error: "No encontramos ese campaign." };

  const summary = async (recorded: boolean, amount: Prisma.Decimal): Promise<RecordDepositResult> => {
    const [deposited, after] = await Promise.all([
      sumDeposits(prisma, campaign),
      prisma.campaign.findUnique({ where: { campaign_id: campaign.campaign_id }, select: { status: true } }),
    ]);
    return {
      ok: true,
      recorded,
      amount: amount.toFixed(7),
      tx_hash: hash,
      network: campaign.network,
      deposited: deposited.toFixed(7),
      missing: missingOf(campaign.budget_amount, deposited).toFixed(7),
      status: after?.status ?? campaign.status,
    };
  };

  // ¿Esa transacción ya se registró? En este campaign es un reintento; en otro, ya se usó.
  const existing = await prisma.campaignLedgerEntry.findUnique({
    where: { idempotency_key: depositKey(hash) },
    select: { campaign_id: true, amount: true },
  });
  if (existing) {
    if (existing.campaign_id === campaign.campaign_id) return summary(false, existing.amount);
    return { ok: false, status: 409, error: "Esta transferencia ya se registró en otro campaign." };
  }

  if (!(CAMPAIGN_DEPOSITABLE as readonly string[]).includes(campaign.status)) {
    return { ok: false, status: 409, error: "Este campaign ya no acepta depósitos." };
  }

  const wallet = deps.wallet === undefined ? readCampaignDepositWallet() : deps.wallet;
  if (!wallet) return { ok: false, status: 503, error: "El fondeo de campaigns no está configurado." };

  const verification = await (deps.verify ?? verifyPaymentOnChain)(
    deps.horizonUrl ?? readHorizonUrl(campaign.network === "mainnet" ? "mainnet" : "testnet"),
    {
      hash,
      destination: wallet,
      memo: campaignDepositMemo(campaign.campaign_id),
      asset: campaignAsset(campaign.asset_code, campaign.asset_issuer),
      minAmount: MIN_DEPOSIT,
      // Cualquiera puede fondear: lo que ata el dinero al campaign es el memo.
      payerAddress: null,
    }
  );
  if (!verification.ok) {
    if (verification.reason === "not_found" || verification.reason === "unavailable") {
      return { ok: false, status: 202, retry: true, error: "Esperando que la red confirme la transferencia." };
    }
    const message =
      verification.reason in REASON_MESSAGE
        ? REASON_MESSAGE[verification.reason as keyof typeof REASON_MESSAGE]
        : "No pudimos verificar la transferencia.";
    return { ok: false, status: 402, error: message };
  }

  try {
    const written = await prisma.$transaction(async (tx) => {
      // Dos depósitos a la vez se forman en fila: el segundo ya ve el primero al sumar,
      // así que un campaign cubierto nunca se queda en awaiting_funding.
      await tx.$queryRaw`SELECT campaign_id FROM Campaign WHERE campaign_id = ${campaign.campaign_id} FOR UPDATE`;
      // La conciliación toma el mismo candado. Mientras se verificaba en Horizon pudo cerrar el
      // campaign: un depósito nunca entra a un ledger ya conciliado.
      const current = await tx.campaign.findUnique({
        where: { campaign_id: campaign.campaign_id },
        select: { status: true },
      });
      if (!current || !(CAMPAIGN_DEPOSITABLE as readonly string[]).includes(current.status)) return false;
      await tx.campaignLedgerEntry.create({
        data: {
          campaign_id: campaign.campaign_id,
          kind: LEDGER_DEPOSIT,
          amount: verification.paid,
          asset_code: campaign.asset_code,
          asset_issuer: campaign.asset_issuer,
          network: campaign.network,
          tx_hash: hash,
          status: LEDGER_CONFIRMED,
          idempotency_key: depositKey(hash),
          note: "Depósito verificado en Horizon",
        },
      });
      const deposited = await sumDeposits(tx, campaign);
      if (deposited.gte(campaign.budget_amount)) {
        // Condicional: si otro depósito ya lo activó (o cambió de estado), no hace nada.
        await tx.campaign.updateMany({
          where: { campaign_id: campaign.campaign_id, status: CAMPAIGN_AWAITING_FUNDING },
          data: { status: CAMPAIGN_ACTIVE },
        });
      }
      return true;
    });
    if (!written) {
      console.error(`[campaigns-deposits] ${hash} llegó a ${campaign.campaign_id} cuando ya no aceptaba depósitos`);
      return { ok: false, status: 409, error: "Este campaign ya no acepta depósitos." };
    }
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      // Otra detección de la misma transacción ganó la carrera.
      const winner = await prisma.campaignLedgerEntry.findUnique({
        where: { idempotency_key: depositKey(hash) },
        select: { campaign_id: true, amount: true },
      });
      if (winner?.campaign_id === campaign.campaign_id) return summary(false, winner.amount);
      return { ok: false, status: 409, error: "Esta transferencia ya se registró en otro campaign." };
    }
    throw err;
  }
  return summary(true, verification.paid);
}
