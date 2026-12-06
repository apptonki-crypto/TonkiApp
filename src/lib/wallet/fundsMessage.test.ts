import { describe, expect, it } from "vitest";

import {
  assetsWithEnough,
  formatFundsAmount,
  insufficientFundsMessage,
  renewalCostLabel,
} from "./fundsMessage";

const xlm = { asset_code: "XLM", amount: "2.1276596", available: "0.0000000", enough: false };
const usdc = { asset_code: "USDC", amount: "0.2500000", available: "10.0000000", enough: true };

describe("mensajes de saldo", () => {
  it("formatea sin ceros de relleno", () => {
    expect(formatFundsAmount("10.0000000")).toBe("10");
    expect(formatFundsAmount("2.1276596")).toBe("2.1277");
    expect(formatFundsAmount(null)).toBe("—");
  });

  it("dice cuánto tiene, cuánto necesita y con qué más puede pagar", () => {
    expect(insufficientFundsMessage(xlm, assetsWithEnough([xlm, usdc], "XLM"), "Carga saldo.")).toBe(
      "Tu wallet tiene 0 XLM y este pago necesita 2.1277 XLM. Puedes pagar con USDC. Carga saldo."
    );
  });

  it("arma el costo de renovar en cada activo", () => {
    expect(renewalCostLabel([xlm, usdc])).toBe("2.1277 XLM o 0.25 USDC");
  });
});
