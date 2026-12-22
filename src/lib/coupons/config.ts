/** Nombre del job diario en JobRun. */
export const REACTIVATION_JOB_NAME = "reactivation";

/** Días completos sin visita para considerar inactivo a un cliente (lo define la tarjeta). */
export const REACTIVATION_GAP_DAYS = 15;

// PENDIENTE DE CONFIRMAR CON EL PM: la tarjeta no define la vigencia ni el beneficio del cupón.
// Es una propuesta de Backend 2: 7 días de vigencia y "10% de descuento en tu próxima visita".
export const DEFAULT_REACTIVATION_COUPON_DAYS = 7;
export const DEFAULT_REACTIVATION_COUPON_BENEFIT = "10% de descuento en tu próxima visita";

export type ReactivationConfig = { gapDays: 15; couponDays: number; benefit: string };

/**
 * `REACTIVATION_COUPON_DAYS` (entero 1..90) y `REACTIVATION_COUPON_BENEFIT` (1..255 caracteres).
 * Si un valor falta o no es válido, se usa el default.
 */
export function readReactivationConfig(
  env: Record<string, string | undefined> = process.env,
): ReactivationConfig {
  const rawDays = env.REACTIVATION_COUPON_DAYS?.trim();
  let couponDays = DEFAULT_REACTIVATION_COUPON_DAYS;
  if (rawDays && /^\d+$/.test(rawDays)) {
    const n = Number(rawDays);
    if (n >= 1 && n <= 90) couponDays = n;
  }
  const rawBenefit = env.REACTIVATION_COUPON_BENEFIT?.trim();
  const benefit =
    rawBenefit && rawBenefit.length <= 255 ? rawBenefit : DEFAULT_REACTIVATION_COUPON_BENEFIT;
  return { gapDays: REACTIVATION_GAP_DAYS, couponDays, benefit };
}
