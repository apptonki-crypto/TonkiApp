import type { WalletMovement } from "src/lib/wallet/types";

const MXN = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const MXN_COMPACT = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatMxn(value: string | null): string {
  if (value === null) return "—";
  const n = Number(value);
  return Number.isFinite(n) ? MXN.format(n) : "—";
}

/** Para el ícono de la cabecera: corto a partir de diez mil pesos. */
export function formatMxnShort(value: string | null): string {
  if (value === null) return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return n >= 10_000 ? MXN_COMPACT.format(n) : MXN.format(n);
}

/**
 * Montos de Stellar (7 decimales) sin ceros de relleno y con separador de miles.
 * Trabaja sobre el texto para no perder precisión con números grandes.
 */
export function formatAssetAmount(amount: string): string {
  const [rawInt, rawFrac = ""] = amount.trim().split(".");
  const negative = rawInt.startsWith("-");
  const int = (negative ? rawInt.slice(1) : rawInt).replace(/^0+(?=\d)/, "") || "0";
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = rawFrac.replace(/0+$/, "");
  return `${negative ? "-" : ""}${grouped}${frac ? `.${frac}` : ""}`;
}

export function movementLabel(m: WalletMovement): string {
  if (m.type === "create_account") {
    return m.direction === "in" ? "Wallet activada" : "Activaste una cuenta";
  }
  if (m.tonki_charge) {
    return m.direction === "in" ? "Cobro de Tonki recibido" : "Pago con Tonki";
  }
  if (m.counterparty === null) return "Conversión entre activos";
  const verb = m.direction === "in" ? "Recibiste" : "Enviaste";
  return m.type === "path_payment" ? `${verb} con conversión` : verb;
}

export function shortAddress(address: string): string {
  return address.length <= 14 ? address : `${address.slice(0, 6)}…${address.slice(-6)}`;
}

export function formatMovementDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("es-MX", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}
