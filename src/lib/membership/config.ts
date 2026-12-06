import { STELLAR_ACCOUNT_PATTERN } from "src/lib/charges/settlement/config";

const DEFAULT_MEMBERSHIP_PRICE_MXN = 5;

/** `MEMBERSHIP_PRICE_MXN` permite bajar el precio para pruebas reales en mainnet. */
export function readMembershipPriceMxn(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.MEMBERSHIP_PRICE_MXN?.trim());
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MEMBERSHIP_PRICE_MXN;
}
export const MEMBERSHIP_DAYS = 30;
export const MEMBERSHIP_REQUIRED_MESSAGE =
  "Necesitas una membresía activa para usar esta función.";
const DAY_MS = 24 * 60 * 60 * 1000;

export function readMembershipWallet(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.MEMBERSHIP_WALLET_ADDRESS?.trim();
  return value && STELLAR_ACCOUNT_PATTERN.test(value) ? value : null;
}

/** Renovar suma días a la vigencia actual si aún no vence. */
export function computeMembershipWindow(
  currentExpiresAt: Date | null,
  now: Date
): { starts_at: Date; expires_at: Date } {
  const start =
    currentExpiresAt && currentExpiresAt.getTime() > now.getTime()
      ? currentExpiresAt
      : now;
  return { starts_at: start, expires_at: new Date(start.getTime() + MEMBERSHIP_DAYS * DAY_MS) };
}
