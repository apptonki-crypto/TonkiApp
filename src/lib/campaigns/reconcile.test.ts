import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  campaign: { findUnique: vi.fn(), update: vi.fn() },
  campaignLedgerEntry: { findMany: vi.fn() },
  campaignReconciliation: { upsert: vi.fn() },
}));
const prismaMock = vi.hoisted(() => ({
  campaign: { findMany: vi.fn() },
  $transaction: vi.fn(),
}));
const math = vi.hoisted(() => ({ computeReconciliation: vi.fn() }));
vi.mock("src/lib/db", () => ({ default: prismaMock }));
vi.mock("./reconcile-math", () => math);

import { listCampaignsToReconcile, reconcileCampaign, toReconciliationView } from "./reconcile";

// 2026-12-15 12:00 CDMX
const NOW = new Date("2026-12-15T18:00:00Z");
const D = (v: string) => new Prisma.Decimal(v);

function campaign(over: Record<string, unknown> = {}) {
  return {
    campaign_id: "c-1",
    admin_id: "negocio-1",
    status: "active",
    end_day: "2026-12-14",
    asset_code: "USDC",
    asset_issuer: `G${"I".repeat(55)}`,
    closed_at: null,
    ...over,
  };
}

function outcome(over: Record<string, unknown> = {}) {
  return {
    principal: D("100"),
    fees: D("1"),
    realized_yield: D("2"),
    expected_amount: D("101"),
    actual_amount: D("101"),
    shortfall: D("0"),
    net_yield: D("1"),
    has_pending_withdraw: false,
    status: "ok",
    reason: null,
    ...over,
  };
}

describe("reconcileCampaign", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    tx.campaign.findUnique.mockResolvedValue(campaign());
    tx.campaignLedgerEntry.findMany.mockResolvedValue([]);
    math.computeReconciliation.mockReturnValue(outcome());
    tx.campaignReconciliation.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => create);
    tx.campaign.update.mockResolvedValue({});
  });

  it("bloquea la fila con FOR UPDATE antes de leer", async () => {
    await reconcileCampaign("c-1", { now: NOW });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.campaign.findUnique.mock.invocationCallOrder[0]);
  });

  it("404 si no existe o es de otro negocio", async () => {
    tx.campaign.findUnique.mockResolvedValue(null);
    expect(await reconcileCampaign("c-1", { now: NOW })).toEqual({ ok: false, status: 404, error: "Ese campaign no existe." });
    tx.campaign.findUnique.mockResolvedValue(campaign());
    expect(await reconcileCampaign("c-1", { now: NOW, adminId: "otro" })).toMatchObject({ ok: false, status: 404 });
    expect(tx.campaign.update).not.toHaveBeenCalled();
  });

  it.each(["pending_approval", "approved", "paid", "cancelled"])("409 si ya está %s", async (status) => {
    tx.campaign.findUnique.mockResolvedValue(campaign({ status }));
    expect(await reconcileCampaign("c-1", { now: NOW })).toEqual({
      ok: false,
      status: 409,
      error: `Ya no se puede conciliar: el campaign está ${status}.`,
    });
  });

  it.each(["draft", "awaiting_funding"])("409 si %s no se fondea", async (status) => {
    tx.campaign.findUnique.mockResolvedValue(campaign({ status }));
    expect(await reconcileCampaign("c-1", { now: NOW })).toEqual({
      ok: false,
      status: 409,
      error: "El campaign todavía no se fondea.",
    });
  });

  it("end_day hoy: 409; ayer: ok", async () => {
    tx.campaign.findUnique.mockResolvedValue(campaign({ end_day: "2026-12-15" }));
    expect(await reconcileCampaign("c-1", { now: NOW })).toEqual({
      ok: false,
      status: 409,
      error: "El campaign termina el 2026-12-15; se concilia después.",
    });
    tx.campaign.findUnique.mockResolvedValue(campaign({ end_day: "2026-12-14" }));
    expect(await reconcileCampaign("c-1", { now: NOW })).toMatchObject({ ok: true });
  });

  it("permite re-conciliar closed, reconciled y blocked", async () => {
    for (const status of ["closed", "reconciled", "blocked"]) {
      tx.campaign.findUnique.mockResolvedValue(campaign({ status }));
      expect(await reconcileCampaign("c-1", { now: NOW })).toMatchObject({ ok: true });
    }
  });

  it("guarda el outcome con upsert y deja reconciled", async () => {
    const entries = [{ kind: "deposit", amount: D("100"), asset_code: "USDC", asset_issuer: "X", status: "confirmed" }];
    tx.campaignLedgerEntry.findMany.mockResolvedValue(entries);
    const r = await reconcileCampaign("c-1", { now: NOW });
    expect(tx.campaignLedgerEntry.findMany).toHaveBeenCalledWith({
      where: { campaign_id: "c-1" },
      select: { kind: true, amount: true, asset_code: true, asset_issuer: true, status: true },
    });
    expect(math.computeReconciliation).toHaveBeenCalledWith({
      asset_code: "USDC",
      asset_issuer: `G${"I".repeat(55)}`,
      entries,
    });
    const arg = tx.campaignReconciliation.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ campaign_id: "c-1" });
    expect(arg.create).toMatchObject({ campaign_id: "c-1", status: "ok", reason: null, computed_at: NOW });
    expect(arg.create.principal.toFixed(7)).toBe("100.0000000");
    expect(arg.update.shortfall.toFixed(7)).toBe("0.0000000");
    expect(arg.update.computed_at).toBe(NOW);
    expect(tx.campaign.update).toHaveBeenCalledWith({
      where: { campaign_id: "c-1" },
      data: { status: "reconciled", blocked_reason: null, closed_at: NOW },
    });
    expect(r).toMatchObject({ ok: true, campaign_status: "reconciled" });
    if (r.ok) {
      expect(r.reconciliation.principal).toBe("100.0000000");
      expect(r.reconciliation.computed_at).toBe(NOW.toISOString());
    }
  });

  it("blocked guarda blocked_reason", async () => {
    math.computeReconciliation.mockReturnValue(
      outcome({ status: "blocked", reason: "Faltan 5 USDC", shortfall: D("5"), actual_amount: D("96") })
    );
    const r = await reconcileCampaign("c-1", { now: NOW });
    expect(tx.campaign.update.mock.calls[0][0].data).toMatchObject({
      status: "blocked",
      blocked_reason: "Faltan 5 USDC",
    });
    expect(r).toMatchObject({ ok: true, campaign_status: "blocked" });
  });

  it("conserva closed_at si ya existía", async () => {
    const before = new Date("2026-12-14T10:00:00Z");
    tx.campaign.findUnique.mockResolvedValue(campaign({ status: "closed", closed_at: before }));
    await reconcileCampaign("c-1", { now: NOW });
    expect(tx.campaign.update.mock.calls[0][0].data.closed_at).toBe(before);
  });
});

describe("toReconciliationView", () => {
  it("formatea con 7 decimales", () => {
    const v = toReconciliationView({ ...outcome(), computed_at: NOW } as never);
    expect(v.fees).toBe("1.0000000");
    expect(v.status).toBe("ok");
  });
});

describe("listCampaignsToReconcile", () => {
  it("filtra activos/cerrados con end_day anterior a hoy CDMX y sin dinero pendiente en Blend", async () => {
    prismaMock.campaign.findMany.mockResolvedValue([{ campaign_id: "a" }, { campaign_id: "b" }]);
    expect(await listCampaignsToReconcile(NOW)).toEqual(["a", "b"]);
    expect(prismaMock.campaign.findMany).toHaveBeenCalledWith({
      where: {
        status: { in: ["active", "closed"] },
        end_day: { lt: "2026-12-15" },
        OR: [
          { ledger_entries: { none: { kind: "supply", status: { in: ["pending", "confirmed"] } } } },
          { ledger_entries: { some: { kind: "withdraw", status: "confirmed" } } },
        ],
      },
      orderBy: { end_day: "asc" },
      take: 200,
      select: { campaign_id: true },
    });
  });
});
