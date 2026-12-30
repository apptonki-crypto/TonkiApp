import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const prismaMock = vi.hoisted(() => ({
  campaign: { findUnique: vi.fn() },
  campaignLedgerEntry: { count: vi.fn() },
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { assertCampaignPayable } from "./payable";

function row(over: Record<string, unknown> = {}, rec: Record<string, unknown> | null = {}) {
  return {
    status: "reconciled",
    reconciliation:
      rec === null
        ? null
        : { status: "ok", shortfall: new Prisma.Decimal("0"), has_pending_withdraw: false, reason: null, ...rec },
    ...over,
  };
}

describe("assertCampaignPayable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.campaign.findUnique.mockResolvedValue(row());
    prismaMock.campaignLedgerEntry.count.mockResolvedValue(0);
  });

  it("ok para reconciled, pending_approval y approved", async () => {
    for (const status of ["reconciled", "pending_approval", "approved"]) {
      prismaMock.campaign.findUnique.mockResolvedValue(row({ status }));
      expect(await assertCampaignPayable("c-1")).toEqual({ ok: true });
    }
    expect(prismaMock.campaignLedgerEntry.count).toHaveBeenCalledWith({
      where: { campaign_id: "c-1", kind: "withdraw", status: "pending" },
    });
  });

  it("404 si no existe", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue(null);
    expect(await assertCampaignPayable("c-1")).toEqual({ ok: false, status: 404, error: "Ese campaign no existe." });
  });

  it("409 si falta conciliar", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue(row({}, null));
    expect(await assertCampaignPayable("c-1")).toEqual({
      ok: false,
      status: 409,
      error: "Falta conciliar el campaign.",
    });
  });

  it("409 con el reason si la conciliación está blocked", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue(row({}, { status: "blocked", reason: "Falta dinero" }));
    expect(await assertCampaignPayable("c-1")).toEqual({ ok: false, status: 409, error: "Falta dinero" });
  });

  it("409 si hay faltante aunque diga ok", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue(row({}, { shortfall: new Prisma.Decimal("0.0000001") }));
    expect(await assertCampaignPayable("c-1")).toMatchObject({ ok: false, status: 409 });
  });

  it("409 si la conciliación guardó un retiro pendiente", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue(row({}, { has_pending_withdraw: true, reason: "Retiro pendiente" }));
    expect(await assertCampaignPayable("c-1")).toEqual({ ok: false, status: 409, error: "Retiro pendiente" });
  });

  it("409 si apareció un retiro pendiente en vivo", async () => {
    prismaMock.campaignLedgerEntry.count.mockResolvedValue(1);
    expect(await assertCampaignPayable("c-1")).toEqual({
      ok: false,
      status: 409,
      error: "Hay un retiro pendiente de Blend.",
    });
  });

  it("409 si el status del campaign no permite pagar", async () => {
    for (const status of ["active", "blocked", "paid", "cancelled"]) {
      prismaMock.campaign.findUnique.mockResolvedValue(row({ status }));
      const r = await assertCampaignPayable("c-1");
      expect(r).toMatchObject({ ok: false, status: 409 });
    }
  });
});
