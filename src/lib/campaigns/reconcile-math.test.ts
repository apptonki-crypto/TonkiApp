import { describe, expect, it } from "vitest";

import { Prisma } from "src/generated/prisma/client";

import { computeReconciliation, type LedgerLine } from "./reconcile-math";

const CODE = "USDC";
const ISSUER = "GISSUER";

function line(
  kind: string,
  amount: string,
  over: Partial<LedgerLine> = {},
): LedgerLine {
  return {
    kind,
    amount: new Prisma.Decimal(amount),
    asset_code: CODE,
    asset_issuer: ISSUER,
    status: "confirmed",
    ...over,
  };
}

function run(entries: LedgerLine[]) {
  return computeReconciliation({
    asset_code: CODE,
    asset_issuer: ISSUER,
    entries,
  });
}

describe("computeReconciliation", () => {
  it("caso feliz con supply, withdraw, fee y realized_yield", () => {
    const r = run([
      line("deposit", "100"),
      line("supply", "-100"),
      line("withdraw", "105"),
      line("fee", "-1"),
      line("realized_yield", "5"),
    ]);
    expect(r.principal.toString()).toBe("100");
    expect(r.actual_amount.toString()).toBe("104");
    expect(r.expected_amount.toString()).toBe("104");
    expect(r.shortfall.toString()).toBe("0");
    expect(r.net_yield.toString()).toBe("4");
    expect(r.status).toBe("ok");
    expect(r.reason).toBeNull();
  });

  it("faltante: withdraw 100 con realized_yield 5", () => {
    const r = run([
      line("deposit", "100"),
      line("supply", "-100"),
      line("withdraw", "100"),
      line("realized_yield", "5"),
    ]);
    expect(r.shortfall.toString()).toBe("5");
    expect(r.status).toBe("blocked");
    expect(r.reason).toBe("Faltan 5.0000000 USDC contra lo esperado.");
  });

  it("retiro pendiente bloquea aunque cuadre", () => {
    const r = run([
      line("deposit", "100"),
      line("supply", "-100"),
      line("withdraw", "100"),
      line("withdraw", "7", { status: "pending" }),
    ]);
    expect(r.shortfall.toString()).toBe("0");
    expect(r.has_pending_withdraw).toBe(true);
    expect(r.status).toBe("blocked");
    expect(r.reason).toBe("Hay un retiro pendiente de Blend.");
  });

  it("dinero que sigue en Blend (supply sin withdraw) es faltante", () => {
    const r = run([line("deposit", "100"), line("supply", "-100")]);
    expect(r.actual_amount.toString()).toBe("0");
    expect(r.shortfall.toString()).toBe("100");
    expect(r.status).toBe("blocked");
  });

  it("las filas pending no cuentan en los montos", () => {
    const r = run([
      line("deposit", "100"),
      line("deposit", "50", { status: "pending" }),
      line("fee", "-3", { status: "pending" }),
    ]);
    expect(r.principal.toString()).toBe("100");
    expect(r.fees.toString()).toBe("0");
    expect(r.status).toBe("ok");
  });

  it("otro emisor no cuenta y bloquea", () => {
    const r = run([
      line("deposit", "100"),
      line("deposit", "40", { asset_issuer: "GOTRO" }),
    ]);
    expect(r.principal.toString()).toBe("100");
    expect(r.status).toBe("blocked");
    expect(r.reason).toBe("Hay movimientos en otro activo o emisor.");
  });

  it("otro asset_code también bloquea", () => {
    const r = run([line("deposit", "100"), line("deposit", "1", { asset_code: "EURC" })]);
    expect(r.principal.toString()).toBe("100");
    expect(r.status).toBe("blocked");
  });

  it("sin depósitos bloquea", () => {
    const r = run([]);
    expect(r.status).toBe("blocked");
    expect(r.reason).toBe("El campaign no tiene depósitos confirmados.");
  });

  it("el signo del fee da igual", () => {
    const base = [line("deposit", "100")];
    const a = run([...base, line("fee", "-2")]);
    const b = run([...base, line("fee", "2")]);
    expect(a.fees.toString()).toBe("2");
    expect(b.fees.toString()).toBe("2");
    expect(a.actual_amount.toString()).toBe(b.actual_amount.toString());
  });

  it("un excedente no bloquea", () => {
    const r = run([
      line("deposit", "100"),
      line("supply", "-100"),
      line("withdraw", "110"),
      line("realized_yield", "5"),
    ]);
    expect(r.actual_amount.toString()).toBe("110");
    expect(r.expected_amount.toString()).toBe("105");
    expect(r.shortfall.toString()).toBe("0");
    expect(r.status).toBe("ok");
  });

  it("el ajuste con signo afecta actual y expected", () => {
    const pos = run([line("deposit", "100"), line("adjustment", "2")]);
    expect(pos.actual_amount.toString()).toBe("102");
    expect(pos.expected_amount.toString()).toBe("102");
    const neg = run([line("deposit", "100"), line("adjustment", "-2")]);
    expect(neg.actual_amount.toString()).toBe("98");
    expect(neg.expected_amount.toString()).toBe("98");
    expect(neg.status).toBe("ok");
  });

  it("varios motivos se unen con '; ' en orden", () => {
    const r = run([
      line("deposit", "100"),
      line("supply", "-100"),
      line("withdraw", "1", { status: "pending" }),
      line("payout_customer", "-1"),
      line("deposit", "5", { asset_issuer: null }),
    ]);
    expect(r.status).toBe("blocked");
    expect(r.reason).toBe(
      [
        "Hay un retiro pendiente de Blend.",
        "Faltan 100.0000000 USDC contra lo esperado.",
        "Hay movimientos en otro activo o emisor.",
        "Ya hay pagos registrados antes de conciliar.",
      ].join("; "),
    );
  });

  it("depósito negativo confirmado bloquea", () => {
    const r = run([line("deposit", "100"), line("deposit", "-10")]);
    expect(r.reason).toContain("Hay un depósito con monto negativo.");
  });

  it("reason no pasa de 255 caracteres", () => {
    const r = run([
      line("deposit", "100"),
      line("supply", "-100"),
      line("withdraw", "1", { status: "pending" }),
      line("payout_merchant", "-1"),
      line("deposit", "-5"),
      line("deposit", "5", { asset_code: "X".repeat(300) }),
    ]);
    expect(r.status).toBe("blocked");
    expect(r.reason!.length).toBeLessThanOrEqual(255);
  });
});
