import { describe, expect, it } from "vitest";

import { readCampaignAsset } from "./config";

const ISSUER = `G${"B".repeat(55)}`;
const OTHER = `G${"C".repeat(55)}`;

describe("readCampaignAsset", () => {
  it("usa CAMPAIGN_ASSET con su emisor", () => {
    expect(readCampaignAsset({ CAMPAIGN_ASSET: `USDC:${ISSUER}` } as never)).toEqual({ code: "USDC", issuer: ISSUER });
  });

  it("sin CAMPAIGN_ASSET toma el primer activo no nativo de PAYMENT_ASSETS", () => {
    expect(readCampaignAsset({ PAYMENT_ASSETS: `native,USDC:${OTHER}` } as never)).toEqual({ code: "USDC", issuer: OTHER });
  });

  it("solo XLM o configuración rota: no hay campaigns", () => {
    expect(readCampaignAsset({ PAYMENT_ASSETS: "native" } as never)).toBeNull();
    expect(readCampaignAsset({ CAMPAIGN_ASSET: "native" } as never)).toBeNull();
    expect(readCampaignAsset({ CAMPAIGN_ASSET: "USDC:nope" } as never)).toBeNull();
  });
});
