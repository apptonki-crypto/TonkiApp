import { Prisma } from "src/generated/prisma/client";

/**
 * Conciliación pura del ledger de un campaign (sin BD ni red).
 *
 * Convención de signo: + entra a la wallet de Tonki del campaign, − sale.
 * Solo cuentan las filas `confirmed` del MISMO asset_code y asset_issuer.
 *
 * Fórmulas:
 *   principal       = Σ deposit
 *   fees            = Σ |fee|
 *   realized_yield  = Σ realized_yield (con signo; dato calculado por Backend 1)
 *   adjustments     = Σ adjustment (con signo)
 *   supplied        = Σ |supply|
 *   withdrawn       = Σ |withdraw|
 *   actual_amount   = principal − supplied + withdrawn − fees + adjustments
 *   expected_amount = principal + realized_yield − fees + adjustments
 *   shortfall       = max(0, expected_amount − actual_amount)
 *   net_yield       = realized_yield − fees
 *
 * Un excedente (actual > expected) no bloquea. El resultado queda "blocked"
 * si hay al menos un motivo de bloqueo; `reason` los une con "; " (máx. 255).
 */

export type LedgerLine = {
  kind: string;
  amount: Prisma.Decimal;
  asset_code: string;
  asset_issuer: string | null;
  status: string;
};

export type ReconcileInput = {
  asset_code: string;
  asset_issuer: string;
  entries: LedgerLine[];
};

export type ReconcileOutcome = {
  principal: Prisma.Decimal;
  fees: Prisma.Decimal;
  realized_yield: Prisma.Decimal;
  expected_amount: Prisma.Decimal;
  actual_amount: Prisma.Decimal;
  shortfall: Prisma.Decimal;
  net_yield: Prisma.Decimal;
  has_pending_withdraw: boolean;
  status: "ok" | "blocked";
  reason: string | null;
};

const MAX_REASON = 255;

export function computeReconciliation(input: ReconcileInput): ReconcileOutcome {
  const zero = new Prisma.Decimal(0);
  const confirmed = input.entries.filter((e) => e.status === "confirmed");
  const sameAsset = (e: LedgerLine) =>
    e.asset_code === input.asset_code && e.asset_issuer === input.asset_issuer;
  const counted = confirmed.filter(sameAsset);

  const sum = (kind: string, abs: boolean) =>
    counted
      .filter((e) => e.kind === kind)
      .reduce((acc, e) => acc.plus(abs ? e.amount.abs() : e.amount), zero);

  const principal = sum("deposit", false);
  const fees = sum("fee", true);
  const realized_yield = sum("realized_yield", false);
  const adjustments = sum("adjustment", false);
  const supplied = sum("supply", true);
  const withdrawn = sum("withdraw", true);

  const actual_amount = principal
    .minus(supplied)
    .plus(withdrawn)
    .minus(fees)
    .plus(adjustments);
  const expected_amount = principal
    .plus(realized_yield)
    .minus(fees)
    .plus(adjustments);
  const diff = expected_amount.minus(actual_amount);
  const shortfall = diff.gt(zero) ? diff : zero;
  const net_yield = realized_yield.minus(fees);

  const has_pending_withdraw = input.entries.some(
    (e) => e.kind === "withdraw" && e.status === "pending",
  );

  const reasons: string[] = [];
  if (has_pending_withdraw) reasons.push("Hay un retiro pendiente de Blend.");
  if (shortfall.gt(zero)) {
    reasons.push(
      `Faltan ${shortfall.toFixed(7)} ${input.asset_code} contra lo esperado.`,
    );
  }
  if (principal.isZero()) {
    reasons.push("El campaign no tiene depósitos confirmados.");
  }
  if (confirmed.some((e) => !sameAsset(e))) {
    reasons.push("Hay movimientos en otro activo o emisor.");
  }
  if (confirmed.some((e) => e.kind === "deposit" && e.amount.isNegative())) {
    reasons.push("Hay un depósito con monto negativo.");
  }
  if (
    confirmed.some(
      (e) => e.kind === "payout_customer" || e.kind === "payout_merchant",
    )
  ) {
    reasons.push("Ya hay pagos registrados antes de conciliar.");
  }

  return {
    principal,
    fees,
    realized_yield,
    expected_amount,
    actual_amount,
    shortfall,
    net_yield,
    has_pending_withdraw,
    status: reasons.length > 0 ? "blocked" : "ok",
    reason: reasons.length > 0 ? reasons.join("; ").slice(0, MAX_REASON) : null,
  };
}
