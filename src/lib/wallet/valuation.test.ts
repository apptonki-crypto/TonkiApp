import { afterEach, describe, expect, it, vi } from "vitest";

import { valueBalances } from "src/lib/wallet/valuation";

const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

const xlm = { asset_code: "XLM", asset_issuer: null, amount: "10.0000000" };
const usdc = { asset_code: "USDC", asset_issuer: ISSUER, amount: "2.5000000" };
const odd = { asset_code: "ZZZ", asset_issuer: ISSUER, amount: "1.0000000" };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("valueBalances", () => {
  it("con precio fijo solo valúa el activo de cobro", async () => {
    vi.stubEnv("PAYMENT_MXN_PER_ASSET", "4");
    const fetchImpl = vi.fn();
    const result = await valueBalances([xlm, usdc], { type: "native" }, fetchImpl);

    expect(result.balances[0].mxn_value).toBe("40.00");
    expect(result.balances[1].mxn_value).toBeNull();
    expect(result.total_mxn).toBe("40.00");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sin tipo de cambio para ningún activo no inventa un total", async () => {
    vi.stubEnv("PAYMENT_MXN_PER_ASSET", "");
    const result = await valueBalances([odd], { type: "native" }, vi.fn());
    expect(result).toEqual({
      balances: [{ ...odd, mxn_value: null }],
      total_mxn: null,
    });
  });
});
