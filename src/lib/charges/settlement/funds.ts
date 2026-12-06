import prisma from "src/lib/db";
import { CHARGE_STATUS_PENDING, isChargeToken } from "src/lib/charges/constants";
import { quotePayerFunds, type AssetFunds } from "src/lib/wallet/funds";

export type ChargeFundsResult =
  | { ok: true; funds: AssetFunds[] }
  | { ok: false; status: number; error: string };

/**
 * Antes de pagar: cuánto costaría el cobro en cada activo y cuánto tiene la wallet del
 * cliente. Solo informa; quién puede pagar lo decide `lockPaymentIntent`.
 */
export async function quoteChargeFunds(
  token: string,
  userId: string,
  deps: Parameters<typeof quotePayerFunds>[2] = {}
): Promise<ChargeFundsResult> {
  if (!isChargeToken(token)) {
    return { ok: false, status: 404, error: "Este código no existe." };
  }
  const [user, charge] = await Promise.all([
    prisma.user.findUnique({
      where: { user_id: userId },
      select: { status: true, wallet_address: true },
    }),
    prisma.charge.findUnique({
      where: { token },
      select: { amount: true, status: true },
    }),
  ]);
  if (!user || user.status !== "active") {
    return { ok: false, status: 401, error: "No autenticado" };
  }
  if (!charge) {
    return { ok: false, status: 404, error: "Este código no existe." };
  }
  if (charge.status !== CHARGE_STATUS_PENDING) {
    return { ok: false, status: 409, error: "Este cobro ya no se puede pagar." };
  }
  return {
    ok: true,
    funds: await quotePayerFunds(charge.amount, user.wallet_address?.trim() || null, deps),
  };
}
