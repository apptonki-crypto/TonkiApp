import { describe, expect, it } from "vitest";

import { formatAssetAmount, movementLabel, shortAddress } from "src/lib/wallet/format";
import type { WalletMovement } from "src/lib/wallet/types";

describe("formatAssetAmount", () => {
  it("quita ceros de relleno y agrupa miles", () => {
    expect(formatAssetAmount("1234567.5000000")).toBe("1,234,567.5");
    expect(formatAssetAmount("54.4059002")).toBe("54.4059002");
    expect(formatAssetAmount("0.0000000")).toBe("0");
    expect(formatAssetAmount("10")).toBe("10");
  });
});

describe("shortAddress", () => {
  it("deja el inicio y el final de la dirección", () => {
    expect(shortAddress("GAD5O3J4EIAFVWVUJ6RSTFO2SOHUKCBIUPGJAZR6MMGHX53QXNZKFWH5")).toBe(
      "GAD5O3…ZKFWH5"
    );
  });
});

describe("movementLabel", () => {
  const base: WalletMovement = {
    id: "1",
    type: "payment",
    direction: "in",
    amount: "1",
    asset_code: "XLM",
    counterparty: "GXXX",
    created_at: "2026-11-28T00:00:00Z",
    tx_hash: "a".repeat(64),
    memo: null,
    tonki_charge: false,
  };

  it("nombra cada tipo de movimiento", () => {
    expect(movementLabel(base)).toBe("Recibiste");
    expect(movementLabel({ ...base, direction: "out" })).toBe("Enviaste");
    expect(movementLabel({ ...base, tonki_charge: true })).toBe("Cobro de Tonki recibido");
    expect(movementLabel({ ...base, direction: "out", tonki_charge: true })).toBe("Pago con Tonki");
    expect(movementLabel({ ...base, type: "create_account" })).toBe("Wallet activada");
    expect(movementLabel({ ...base, type: "path_payment", counterparty: null })).toBe(
      "Conversión entre activos"
    );
  });
});
