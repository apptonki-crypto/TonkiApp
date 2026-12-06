import type { AssetFunds } from "src/lib/wallet/funds";

/** Monto legible: hasta 4 decimales, sin ceros de relleno. */
export function formatFundsAmount(value: string | null): string {
  if (value === null) return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return n.toLocaleString("es-MX", { maximumFractionDigits: 4 });
}

/** Activos en los que la wallet sí alcanza, salvo `except`. */
export function assetsWithEnough(funds: AssetFunds[] | null | undefined, except?: string): string[] {
  return (funds ?? [])
    .filter((f) => f.enough === true && f.asset_code !== except)
    .map((f) => f.asset_code);
}

/**
 * Aviso para un activo cuyo saldo no alcanza. `others` son los activos que sí alcanzan;
 * `fallback` es lo que puede hacer el usuario además (p. ej. cargar saldo).
 */
export function insufficientFundsMessage(
  funds: AssetFunds,
  others: string[] = [],
  fallback = "Carga saldo en tu wallet y vuelve a intentar."
): string {
  const code = funds.asset_code;
  const base = `Tu wallet tiene ${formatFundsAmount(funds.available)} ${code} y este pago necesita ${formatFundsAmount(funds.amount)} ${code}.`;
  const alt = others.length ? ` Puedes pagar con ${others.join(" o ")}.` : "";
  return `${base}${alt} ${fallback}`.trim();
}

/** Monto por activo para renovar, p. ej. "2.13 XLM o 20.5 USDC". */
export function renewalCostLabel(funds: AssetFunds[] | null | undefined): string {
  return (funds ?? [])
    .filter((f) => f.amount !== null)
    .map((f) => `${formatFundsAmount(f.amount)} ${f.asset_code}`)
    .join(" o ");
}
