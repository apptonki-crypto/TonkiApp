import { randomBytes } from "node:crypto";

/** Sin caracteres ambiguos (0, O, 1, I, L). */
export const COUPON_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const COUPON_CODE_LENGTH = 10;

/** Código de cupón aleatorio. Descarta bytes sobrantes para que no haya sesgo (módulo). */
export function generateCouponCode(
  randomBytesFn: (n: number) => Buffer = randomBytes,
): string {
  const size = COUPON_CODE_ALPHABET.length;
  const limit = 256 - (256 % size);
  let out = "";
  while (out.length < COUPON_CODE_LENGTH) {
    const bytes = randomBytesFn(COUPON_CODE_LENGTH * 2);
    for (const b of bytes) {
      if (b >= limit) continue;
      out += COUPON_CODE_ALPHABET[b % size];
      if (out.length === COUPON_CODE_LENGTH) break;
    }
  }
  return out;
}

/** Mayúsculas, sin espacios ni guiones. Nulo si no cumple el alfabeto o el largo. */
export function normalizeCouponCode(input: string): string | null {
  if (typeof input !== "string") return null;
  const code = input.trim().toUpperCase().replace(/[\s-]+/g, "");
  if (code.length !== COUPON_CODE_LENGTH) return null;
  for (const ch of code) if (!COUPON_CODE_ALPHABET.includes(ch)) return null;
  return code;
}
