import { Prisma } from "src/generated/prisma/client";
import prisma from "src/lib/db";
import {
  PAY_STATUS_AWAITING,
  PAY_STATUS_CONFIRMED,
  TX_HASH_PATTERN,
  readHorizonUrl,
} from "src/lib/charges/settlement/config";
import { verifyPaymentOnChain } from "src/lib/charges/settlement/horizon";
import { assetFromColumns } from "src/lib/charges/settlement/intent";
import { computeMembershipWindow } from "src/lib/membership/config";
import { getMembershipExpiry } from "src/lib/membership/status";

export type MembershipSettleResult =
  | { ok: true; expires_at: string }
  | { ok: false; status: number; error: string; retry?: boolean };

const REASON_MESSAGE = {
  failed: "La transferencia falló en la red.",
  memo_mismatch: "La transferencia no corresponde a esta membresía.",
  no_matching_payment: "La transferencia no llegó a la wallet de Tonki.",
  underpaid: "La transferencia es menor al monto de la membresía.",
} as const;

/** Verifica en Horizon el pago del admin y activa la membresía. Nunca confía en el cliente. */
export async function settleMembershipPayment(
  adminId: string,
  txHash: string | null,
  deps: { fetchImpl?: typeof fetch; horizonUrl?: string; now?: () => Date } = {}
): Promise<MembershipSettleResult> {
  const hash = (txHash?.trim() ?? "").toLowerCase();
  if (!TX_HASH_PATTERN.test(hash)) {
    return { ok: false, status: 400, error: "Falta el hash de la transferencia." };
  }

  // Ya procesado con este hash: idempotente.
  const done = await prisma.membership.findUnique({
    where: { pay_tx_hash: hash },
    select: { admin_id: true, expires_at: true },
  });
  if (done) {
    if (done.admin_id !== adminId || !done.expires_at) {
      return { ok: false, status: 409, error: "Esta transferencia ya se usó." };
    }
    return { ok: true, expires_at: done.expires_at.toISOString() };
  }

  // La transferencia lleva el memo del intent; el servidor la busca entre los pendientes del admin.
  const pending = await prisma.membership.findMany({
    where: { admin_id: adminId, pay_status: PAY_STATUS_AWAITING },
    orderBy: { created_at: "desc" },
    take: 10,
  });
  if (pending.length === 0) {
    return { ok: false, status: 409, error: "Inicia el pago de la membresía antes de confirmarlo." };
  }

  const payer = await prisma.user.findUnique({
    where: { user_id: adminId },
    select: { wallet_address: true },
  });

  let lastReason: string | null = null;
  for (const row of pending) {
    const asset = assetFromColumns(row.pay_asset_code, row.pay_asset_issuer);
    if (!asset || !row.pay_amount || !row.pay_destination || !row.pay_memo) continue;
    const verification = await verifyPaymentOnChain(
      deps.horizonUrl ?? readHorizonUrl(row.pay_network === "mainnet" ? "mainnet" : "testnet"),
      {
        hash,
        destination: row.pay_destination,
        memo: row.pay_memo,
        asset,
        minAmount: row.pay_amount,
        payerAddress: payer?.wallet_address?.trim() || null,
      },
      deps.fetchImpl
    );
    if (!verification.ok) {
      if (verification.reason === "not_found" || verification.reason === "unavailable") {
        return {
          ok: false,
          status: 202,
          retry: true,
          error: "Esperando que la red confirme tu transferencia.",
        };
      }
      lastReason = verification.reason;
      continue;
    }

    const now = (deps.now ?? (() => new Date()))();
    const window = computeMembershipWindow(await getMembershipExpiry(adminId), now);
    try {
      const marked = await prisma.membership.updateMany({
        where: { membership_id: row.membership_id, pay_status: PAY_STATUS_AWAITING },
        data: {
          pay_status: PAY_STATUS_CONFIRMED,
          pay_tx_hash: hash,
          pay_confirmed_at: now,
          starts_at: window.starts_at,
          expires_at: window.expires_at,
        },
      });
      if (marked.count !== 1) {
        return { ok: false, status: 409, error: "Este pago ya se procesó." };
      }
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        return { ok: false, status: 409, error: "Esta transferencia ya se usó." };
      }
      throw err;
    }
    return { ok: true, expires_at: window.expires_at.toISOString() };
  }

  const message =
    lastReason && lastReason in REASON_MESSAGE
      ? REASON_MESSAGE[lastReason as keyof typeof REASON_MESSAGE]
      : "No encontramos un pago pendiente que coincida.";
  return { ok: false, status: 402, error: message };
}
