import { describe, expect, it } from "vitest";

import {
  pickSettlementAsset,
  readSettlementAsset,
  readSettlementAssetCodes,
  readSettlementAssets,
} from "./config";

const USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const USDC = { type: "credit_alphanum4", code: "USDC", issuer: USDC_ISSUER };
const env = (vars: Record<string, string>) => vars as NodeJS.ProcessEnv;

describe("activos de pago", () => {
  it("sin variables: solo XLM", () => {
    expect(readSettlementAssets(env({}))).toEqual([{ type: "native" }]);
  });

  it("PAYMENT_ASSET sigue funcionando como activo único", () => {
    expect(readSettlementAssets(env({ PAYMENT_ASSET: `USDC:${USDC_ISSUER}` }))).toEqual([USDC]);
  });

  it("PAYMENT_ASSETS da la lista y gana sobre PAYMENT_ASSET; el primero es el predeterminado", () => {
    const e = env({ PAYMENT_ASSETS: ` native , USDC:${USDC_ISSUER}`, PAYMENT_ASSET: "native" });
    expect(readSettlementAssetCodes(e)).toEqual(["XLM", "USDC"]);
    expect(readSettlementAsset(e)).toEqual({ type: "native" });
  });

  it("rechaza un código repetido o un activo mal escrito", () => {
    expect(() => readSettlementAssets(env({ PAYMENT_ASSETS: "native,XLM" }))).toThrow(/repite/);
    expect(() => readSettlementAssets(env({ PAYMENT_ASSETS: "native,USDC" }))).toThrow();
  });

  it("elige por código sin importar mayúsculas; un código no habilitado da null", () => {
    const e = env({ PAYMENT_ASSETS: `native,USDC:${USDC_ISSUER}` });
    expect(pickSettlementAsset(null, e)).toEqual({ type: "native" });
    expect(pickSettlementAsset("usdc", e)).toEqual(USDC);
    expect(pickSettlementAsset("EURC", e)).toBeNull();
    expect(pickSettlementAsset("USDC", env({}))).toBeNull();
  });
});
