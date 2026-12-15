import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  campaign: { findUnique: vi.fn(), update: vi.fn() },
  campaignSnapshot: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  charge: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
}));
const prismaMock = vi.hoisted(() => ({
  campaign: { findUnique: vi.fn() },
  campaignSnapshot: { findUnique: vi.fn() },
  $transaction: vi.fn(),
}));
const math = vi.hoisted(() => ({ campaignVisitStats: vi.fn(), buildSnapshot: vi.fn(), snapshotEntriesHash: vi.fn() }));
const payable = vi.hoisted(() => ({ assertCampaignPayable: vi.fn() }));
vi.mock("src/lib/db", () => ({ default: prismaMock }));
vi.mock("./snapshot-math", () => math);
vi.mock("./payable", () => payable);

import { approveCampaignSnapshot, freezeCampaignSnapshot, getCampaignSnapshot } from "./snapshot";

// 2026-12-15 12:00 CDMX
const NOW = new Date("2026-12-15T18:00:00Z");
const D = (v: string) => new Prisma.Decimal(v);

function campaign(over: Record<string, unknown> = {}) {
  return {
    campaign_id: "c-1",
    admin_id: "negocio-1",
    establishment_id: "est-1",
    status: "reconciled",
    start_day: "2026-12-01",
    end_day: "2026-12-14",
    criteria: "visits",
    max_winners: 3,
    min_qualified_visits: 1,
    blocked_reason: null,
    reconciliation: { status: "ok", principal: D("100"), net_yield: D("2"), reason: null },
    ...over,
  };
}

function storedEntry(over: Record<string, unknown> = {}) {
  return {
    user_id: "u-1",
    wallet_address: `G${"A".repeat(55)}`,
    qualified_visits: 3,
    tonkis: 30,
    spent: D("300"),
    score: D("3"),
    rank: 1,
    amount: D("100"),
    user: { name: "Ana" },
    ...over,
  };
}

function storedSnapshot(over: Record<string, unknown> = {}) {
  return {
    snapshot_id: "s-1",
    campaign_id: "c-1",
    status: "pending_approval",
    frozen_at: NOW,
    total_customers_amount: D("100"),
    merchant_amount: D("2"),
    entries_hash: "h1",
    approved_by_user_id: null,
    approved_at: null,
    entries: [storedEntry()],
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
  tx.campaign.findUnique.mockResolvedValue(campaign());
  tx.campaignSnapshot.findUnique.mockResolvedValue(null);
  tx.campaignSnapshot.create.mockResolvedValue({});
  tx.campaign.update.mockResolvedValue({});
  tx.charge.findMany.mockResolvedValue([]);
  tx.user.findMany.mockResolvedValue([]);
  math.campaignVisitStats.mockReturnValue([{ user_id: "u-1", visits: 3, tonkis: 30, spent: 300 }]);
  math.buildSnapshot.mockReturnValue({
    entries: [
      {
        user_id: "u-1",
        wallet_address: `G${"A".repeat(55)}`,
        qualified_visits: 3,
        tonkis: 30,
        spent: D("300"),
        score: D("3"),
        rank: 1,
        amount: D("100"),
      },
    ],
    total_customers_amount: D("100"),
    merchant_amount: D("2"),
    entries_hash: "h1",
  });
  math.snapshotEntriesHash.mockReturnValue("h1");
  payable.assertCampaignPayable.mockResolvedValue({ ok: true });
});

describe("freezeCampaignSnapshot", () => {
  it("bloquea la fila con FOR UPDATE antes de leer", async () => {
    await freezeCampaignSnapshot("c-1", { adminId: "negocio-1", now: NOW });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.campaign.findUnique.mock.invocationCallOrder[0]);
  });

  it("404 si es de otro admin o no existe", async () => {
    expect(await freezeCampaignSnapshot("c-1", { adminId: "otro", now: NOW })).toEqual({
      ok: false,
      status: 404,
      error: "Ese campaign no existe.",
    });
    tx.campaign.findUnique.mockResolvedValue(null);
    expect(await freezeCampaignSnapshot("c-1", { adminId: "negocio-1", now: NOW })).toMatchObject({ ok: false, status: 404 });
    expect(tx.campaignSnapshot.create).not.toHaveBeenCalled();
  });

  it("rechaza cierre anticipado: end_day hoy -> 409, ayer -> ok", async () => {
    tx.campaign.findUnique.mockResolvedValue(campaign({ end_day: "2026-12-15" }));
    expect(await freezeCampaignSnapshot("c-1", { adminId: "negocio-1", now: NOW })).toEqual({
      ok: false,
      status: 409,
      error: "El campaign termina el 2026-12-15; no se puede cerrar antes.",
    });
    expect(tx.campaignSnapshot.create).not.toHaveBeenCalled();

    tx.campaignSnapshot.findUnique.mockResolvedValueOnce(null).mockResolvedValue(storedSnapshot());
    tx.campaign.findUnique.mockResolvedValue(campaign({ end_day: "2026-12-14" }));
    expect(await freezeCampaignSnapshot("c-1", { adminId: "negocio-1", now: NOW })).toMatchObject({ ok: true, created: true });
  });

  it("exige reconciled con conciliación ok", async () => {
    tx.campaign.findUnique.mockResolvedValue(campaign({ status: "active" }));
    expect(await freezeCampaignSnapshot("c-1", { adminId: "negocio-1", now: NOW })).toEqual({
      ok: false,
      status: 409,
      error: "Primero concilia el campaign sin bloqueos.",
    });
    tx.campaign.findUnique.mockResolvedValue(
      campaign({ status: "blocked", blocked_reason: "Faltante de fondos", reconciliation: { status: "blocked", reason: "x" } })
    );
    const r = await freezeCampaignSnapshot("c-1", { adminId: "negocio-1", now: NOW });
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(!r.ok && r.error).toContain("Faltante de fondos");
    tx.campaign.findUnique.mockResolvedValue(campaign({ reconciliation: null }));
    expect(await freezeCampaignSnapshot("c-1", { adminId: "negocio-1", now: NOW })).toMatchObject({ ok: false, status: 409 });
  });

  it("es idempotente: un snapshot existente se devuelve sin recalcular ni crear", async () => {
    tx.campaignSnapshot.findUnique.mockResolvedValue(storedSnapshot());
    const r = await freezeCampaignSnapshot("c-1", { adminId: "negocio-1", now: NOW });
    expect(r).toMatchObject({ ok: true, created: false });
    expect(tx.charge.findMany).not.toHaveBeenCalled();
    expect(math.buildSnapshot).not.toHaveBeenCalled();
    expect(tx.campaignSnapshot.create).not.toHaveBeenCalled();
    expect(tx.campaign.update).not.toHaveBeenCalled();
  });

  it("crea el snapshot pending_approval con entries y deja el campaign pending_approval", async () => {
    tx.campaignSnapshot.findUnique.mockResolvedValueOnce(null).mockResolvedValue(storedSnapshot());
    const r = await freezeCampaignSnapshot("c-1", { adminId: "negocio-1", now: NOW });
    const arg = tx.campaignSnapshot.create.mock.calls[0][0].data;
    expect(arg).toMatchObject({ campaign_id: "c-1", status: "pending_approval", frozen_at: NOW, entries_hash: "h1" });
    expect(arg.entries.create).toHaveLength(1);
    expect(arg.entries.create[0]).not.toHaveProperty("name");
    expect(tx.campaign.update).toHaveBeenCalledWith({ where: { campaign_id: "c-1" }, data: { status: "pending_approval" } });
    expect(r).toMatchObject({ ok: true, created: true });
    if (r.ok) {
      expect(r.snapshot.total_customers_amount).toBe("100.0000000");
      expect(r.snapshot.entries[0]).toMatchObject({ name: "Ana", spent: "300.00", score: "3.0000000", amount: "100.0000000" });
    }
    expect(math.buildSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ criteria: "visits", maxWinners: 3, minQualifiedVisits: 1 })
    );
  });

  it("consulta cargos con ventana amplia y mapea credited_at/points", async () => {
    tx.campaignSnapshot.findUnique.mockResolvedValueOnce(null).mockResolvedValue(storedSnapshot());
    const upd = new Date("2026-12-05T10:00:00Z");
    tx.charge.findMany.mockResolvedValue([
      { claimed_by_user_id: "u-1", establishment_id: "est-1", amount: D("50"), pay_confirmed_at: null, updated_at: upd, reward: null },
      { claimed_by_user_id: null, establishment_id: "est-1", amount: D("50"), pay_confirmed_at: null, updated_at: upd, reward: null },
    ]);
    await freezeCampaignSnapshot("c-1", { adminId: "negocio-1", now: NOW });
    const where = tx.charge.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ establishment_id: "est-1", status: "credited", claimed_by_user_id: { not: null } });
    const range = { gte: new Date("2026-11-30T00:00:00Z"), lte: new Date("2026-12-16T00:00:00Z") };
    expect(where.OR).toEqual([
      { pay_confirmed_at: range },
      { pay_confirmed_at: null, updated_at: range },
    ]);
    const [charges, scope] = math.campaignVisitStats.mock.calls[0];
    expect(charges).toEqual([{ user_id: "u-1", establishment_id: "est-1", amount: D("50"), points: 0, credited_at: upd }]);
    expect(scope).toEqual({ establishmentId: "est-1", startDay: "2026-12-01", endDay: "2026-12-14" });
    expect(tx.user.findMany.mock.calls[0][0].where).toMatchObject({ user_id: { in: ["u-1"] }, type: "user", status: "active" });
  });
});

describe("getCampaignSnapshot", () => {
  it("404 si es de otro admin o no hay snapshot; ok con created:false", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue({ admin_id: "negocio-1" });
    prismaMock.campaignSnapshot.findUnique.mockResolvedValue(null);
    expect(await getCampaignSnapshot("c-1", "otro")).toMatchObject({ ok: false, status: 404 });
    expect(await getCampaignSnapshot("c-1", "negocio-1")).toMatchObject({ ok: false, status: 404 });
    prismaMock.campaignSnapshot.findUnique.mockResolvedValue(storedSnapshot());
    expect(await getCampaignSnapshot("c-1", "negocio-1")).toMatchObject({ ok: true, created: false });
  });
});

describe("approveCampaignSnapshot", () => {
  const base = { adminId: "negocio-1", entriesHash: "h1", now: NOW };

  beforeEach(() => {
    tx.campaignSnapshot.findUnique.mockResolvedValue(storedSnapshot());
    tx.campaignSnapshot.update.mockResolvedValue({ approved_at: NOW });
    tx.campaign.findUnique.mockResolvedValue(campaign({ status: "pending_approval" }));
  });

  it("FOR UPDATE antes de leer", async () => {
    await approveCampaignSnapshot("c-1", base);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.campaign.findUnique.mock.invocationCallOrder[0]);
  });

  it("otro admin -> 404", async () => {
    expect(await approveCampaignSnapshot("c-1", { ...base, adminId: "otro" })).toMatchObject({ ok: false, status: 404 });
    expect(tx.campaignSnapshot.update).not.toHaveBeenCalled();
  });

  it("sin snapshot -> 409", async () => {
    tx.campaignSnapshot.findUnique.mockResolvedValue(null);
    expect(await approveCampaignSnapshot("c-1", base)).toEqual({ ok: false, status: 409, error: "Primero congela los elegibles." });
  });

  it("hash enviado distinto -> 409", async () => {
    expect(await approveCampaignSnapshot("c-1", { ...base, entriesHash: "otro" })).toEqual({
      ok: false,
      status: 409,
      error: "Los elegibles cambiaron; revisa el snapshot antes de aprobar.",
    });
    expect(tx.campaignSnapshot.update).not.toHaveBeenCalled();
  });

  it("entries alteradas (hash recalculado distinto) -> 409", async () => {
    math.snapshotEntriesHash.mockReturnValue("manipulado");
    expect(await approveCampaignSnapshot("c-1", base)).toEqual({
      ok: false,
      status: 409,
      error: "El snapshot fue alterado; no se puede aprobar.",
    });
    expect(tx.campaignSnapshot.update).not.toHaveBeenCalled();
  });

  it("payable bloqueado -> devuelve su error", async () => {
    payable.assertCampaignPayable.mockResolvedValue({ ok: false, status: 409, error: "Hay un retiro pendiente de Blend." });
    expect(await approveCampaignSnapshot("c-1", base)).toEqual({
      ok: false,
      status: 409,
      error: "Hay un retiro pendiente de Blend.",
    });
    expect(tx.campaignSnapshot.update).not.toHaveBeenCalled();
    expect(tx.campaign.update).not.toHaveBeenCalled();
  });

  it("ok actualiza snapshot y campaign", async () => {
    const r = await approveCampaignSnapshot("c-1", base);
    expect(r).toMatchObject({ ok: true, snapshot: { status: "approved", approved_at: NOW.toISOString() } });
    expect(tx.campaignSnapshot.update).toHaveBeenCalledWith({
      where: { snapshot_id: "s-1" },
      data: { status: "approved", approved_by_user_id: "negocio-1", approved_at: NOW },
    });
    expect(tx.campaign.update).toHaveBeenCalledWith({
      where: { campaign_id: "c-1" },
      data: { status: "approved", approved_at: NOW, approved_by_user_id: "negocio-1" },
    });
  });

  it("repetir aprobado con el mismo hash es idempotente; con otro hash o rejected -> 409", async () => {
    tx.campaignSnapshot.findUnique.mockResolvedValue(storedSnapshot({ status: "approved", approved_at: NOW }));
    expect(await approveCampaignSnapshot("c-1", base)).toMatchObject({ ok: true, created: false });
    expect(tx.campaignSnapshot.update).not.toHaveBeenCalled();
    expect(await approveCampaignSnapshot("c-1", { ...base, entriesHash: "x" })).toMatchObject({ ok: false, status: 409 });
    tx.campaignSnapshot.findUnique.mockResolvedValue(storedSnapshot({ status: "rejected" }));
    expect(await approveCampaignSnapshot("c-1", base)).toMatchObject({ ok: false, status: 409 });
  });
});
