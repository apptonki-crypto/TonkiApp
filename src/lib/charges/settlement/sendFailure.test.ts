import { describe, expect, it } from "vitest";

import { describeSendPaymentFailure, isRecoveryRequired } from "./sendFailure";

describe("describeSendPaymentFailure", () => {
  it("fondos insuficientes en varias formas que devuelve la red", () => {
    for (const details of [
      "op_underfunded",
      "Insufficient balance",
      "tx_insufficient_balance",
      "not enough XLM",
    ]) {
      expect(describeSendPaymentFailure({ status: "error", details })).toMatch(
        /saldo suficiente/
      );
    }
  });

  it("wallet sin línea de confianza del activo", () => {
    expect(
      describeSendPaymentFailure({ status: "error", details: "op_no_trust" })
    ).toMatch(/habilitado el activo/);
  });

  it("wallet del negocio sin activar", () => {
    expect(
      describeSendPaymentFailure({ status: "error", details: "op_no_destination" })
    ).toMatch(/wallet del negocio/);
  });

  it("el cliente rechazó o canceló", () => {
    expect(
      describeSendPaymentFailure({ status: "error", details: "User rejected" })
    ).toMatch(/se canceló/);
  });

  it("wallet sin método de recuperación", () => {
    const o = { status: "error", code: "SDK_WALLET_RECOVERY_REQUIRED" };
    expect(isRecoveryRequired(o)).toBe(true);
    expect(describeSendPaymentFailure(o)).toMatch(/recuperación/);
  });

  it("conflicto 409 / pago en proceso", () => {
    expect(
      describeSendPaymentFailure({ status: "error", code: "TX_IN_PROGRESS" })
    ).toMatch(/pago en proceso/);
    expect(
      describeSendPaymentFailure({ status: "error", details: "tx_bad_seq" })
    ).toMatch(/pago en proceso/);
  });

  it("aprobación pendiente en otro dispositivo", () => {
    expect(describeSendPaymentFailure({ status: "cosign_pending" })).toMatch(/Aprueba/);
  });

  it("error desconocido o sin detalle: mensaje genérico, sin texto crudo de la red", () => {
    expect(describeSendPaymentFailure({ status: "error" })).toBe(
      "No se pudo enviar el pago. Si acabas de intentar otro, espera unos segundos y vuelve a intentar."
    );
    expect(
      describeSendPaymentFailure({ status: "error", details: "xdr_internal_7731" })
    ).not.toMatch(/xdr_internal/);
  });
});
