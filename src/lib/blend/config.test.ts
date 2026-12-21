import { describe, expect, it } from "vitest";

import { BLEND_TESTNET_DEFAULTS, blendCampaignAsset, readBlendConfig } from "./config";

describe("readBlendConfig", () => {
  it("usa los defaults de testnet sin env", () => {
    expect(readBlendConfig({})).toEqual(BLEND_TESTNET_DEFAULTS);
  });

  it("env sustituye cada valor e ignora vacíos", () => {
    const cfg = readBlendConfig({ BLEND_POOL_ID: " CPOOL ", BLEND_USDC_ISSUER: "" });
    expect(cfg.poolId).toBe("CPOOL");
    expect(cfg.usdcIssuer).toBe(BLEND_TESTNET_DEFAULTS.usdcIssuer);
  });

  it("arma CAMPAIGN_ASSET con el emisor del pool", () => {
    expect(blendCampaignAsset(BLEND_TESTNET_DEFAULTS)).toBe(
      "USDC:GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56",
    );
  });
});
