import { describe, expect, it } from "vitest";

import { Prisma } from "src/generated/prisma/client";

import { toCampaignView, type CampaignRow } from "./view";

const ISSUER = `G${"B".repeat(55)}`;
const NOW = new Date("2026-12-14T18:00:00Z");
const d = (v: string) => new Prisma.Decimal(v);

const base = {
  campaign_id: "camp-1",
  establishment_id: "est-1",
  name: "C",
  budget_amount: d("100"),
  asset_code: "USDC",
  asset_issuer: ISSUER,
  network: "testnet",
  start_day: "2026-12-15",
  end_day: "2026-12-31",
  criteria: "visits",
  max_winners: 10,
  min_qualified_visits: 1,
  merchant_wallet: `G${"W".repeat(55)}`,
  status: "awaiting_funding",
  idempotency_key: "k",
  created_at: NOW,
  establishment: { name: "Local" },
  ad_bookings: [],
} as unknown as CampaignRow;

describe("toCampaignView: fondeo", () => {
  it("solo cuentan depósitos del mismo USDC y emisor; otro emisor no fondea", () => {
    const v = toCampaignView(
      {
        ...base,
        ledger_entries: [
          { amount: d("60"), asset_code: "USDC", asset_issuer: ISSUER },
          { amount: d("40"), asset_code: "USDC", asset_issuer: `G${"Z".repeat(55)}` },
        ],
      } as CampaignRow,
      NOW
    );
    expect(v.funding.rewards).toMatchObject({ deposited: "60.0000000", missing: "40.0000000" });
  });

  it("depositar de más no deja faltante negativo", () => {
    const v = toCampaignView(
      { ...base, ledger_entries: [{ amount: d("120"), asset_code: "USDC", asset_issuer: ISSUER }] } as CampaignRow,
      NOW
    );
    expect(v.funding.rewards.missing).toBe("0.0000000");
  });

  it("un anuncio sin pagar con el apartado vencido sale como expired en ad_fees", () => {
    const v = toCampaignView(
      {
        ...base,
        ledger_entries: [],
        ad_bookings: [
          {
            booking_id: "bk-1",
            start_day: "2026-12-15",
            end_day: "2026-12-15",
            amount: d("1"),
            pay_asset_code: "XLM",
            status: "awaiting_payment",
            hold_expires_at: new Date(NOW.getTime() - 1),
          },
        ],
      } as CampaignRow,
      NOW
    );
    expect(v.funding.ad_fees[0].status).toBe("expired");
  });
});
