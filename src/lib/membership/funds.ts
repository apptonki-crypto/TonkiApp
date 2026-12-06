import prisma from "src/lib/db";
import { readMembershipPriceMxn } from "src/lib/membership/config";
import type { MembershipStatus } from "src/lib/membership/status";
import { quotePayerFunds, type AssetFunds } from "src/lib/wallet/funds";

/** Días antes del vencimiento en que se avisa que la wallet no alcanza para renovar. */
export const RENEWAL_ALERT_DAYS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Cuánto cuesta la membresía en cada activo y cuánto tiene la wallet del admin. */
export async function readMembershipFunds(
  adminId: string,
  deps: Parameters<typeof quotePayerFunds>[2] = {}
): Promise<AssetFunds[]> {
  const admin = await prisma.user.findUnique({
    where: { user_id: adminId },
    select: { wallet_address: true },
  });
  return quotePayerFunds(readMembershipPriceMxn(), admin?.wallet_address?.trim() || null, deps);
}

/**
 * La membresía está vigente, vence en `RENEWAL_ALERT_DAYS` días o menos, y la wallet no
 * alcanza para renovarla en ningún activo. Si no se pudo leer algún saldo, no se avisa.
 */
export function needsRenewalFundsAlert(
  status: MembershipStatus,
  funds: AssetFunds[],
  now: Date = new Date()
): boolean {
  if (!status.active || !status.expires_at) return false;
  const left = new Date(status.expires_at).getTime() - now.getTime();
  if (left > RENEWAL_ALERT_DAYS * DAY_MS) return false;
  return funds.length > 0 && funds.every((f) => f.enough === false);
}
