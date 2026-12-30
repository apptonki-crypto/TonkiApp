import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const tx = vi.hoisted(() => ({
  promoOptIn: { findUnique: vi.fn() },
  establishmentCheckIn: { aggregate: vi.fn() },
  $queryRaw: vi.fn(),
  inactivityEpisode: { create: vi.fn() },
  establishment: { findUnique: vi.fn() },
  coupon: { create: vi.fn() },
  inboxMessage: { create: vi.fn() },
}));
const prismaMock = vi.hoisted(() => ({
  jobRun: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  coupon: { updateMany: vi.fn() },
  promoOptIn: { findMany: vi.fn() },
  establishmentCheckIn: { groupBy: vi.fn() },
  inactivityEpisode: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
const codeMock = vi.hoisted(() => ({ generateCouponCode: vi.fn() }));
vi.mock("src/lib/db", () => ({ default: prismaMock }));
vi.mock("./code", () => codeMock);

import { runReactivationJob } from "./reactivation-job";

// 2026-12-17 12:00 CDMX
const NOW = new Date("2026-12-17T18:00:00Z");
const p2002 = () => new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" });

const U = "u-1";
const E = "e-1";
// 15 días completos al 2026-12-17
const LAST_OK = "2026-12-01";
// 14 días completos al 2026-12-17
const LAST_14 = "2026-12-02";

function setVisits(day: string | null, user = U, est = E) {
  prismaMock.establishmentCheckIn.groupBy.mockResolvedValue(
    day ? [{ user_id: user, establishment_id: est, _max: { day } }] : [],
  );
}

describe("runReactivationJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.jobRun.create.mockResolvedValue({});
    prismaMock.jobRun.update.mockResolvedValue({});
    prismaMock.coupon.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.promoOptIn.findMany.mockResolvedValue([{ user_id: U, establishment_id: E }]);
    prismaMock.$queryRaw.mockResolvedValue([]);
    prismaMock.inactivityEpisode.findMany.mockResolvedValue([]);
    prismaMock.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    setVisits(LAST_OK);
    tx.promoOptIn.findUnique.mockResolvedValue({ opted_in: true });
    tx.establishmentCheckIn.aggregate.mockResolvedValue({ _max: { day: LAST_OK } });
    tx.$queryRaw.mockResolvedValue([]);
    tx.inactivityEpisode.create.mockResolvedValue({ episode_id: "ep-1" });
    tx.establishment.findUnique.mockResolvedValue({ name: "Café Luna" });
    tx.coupon.create.mockResolvedValue({ coupon_id: "c-1", code: "ABCDEFGHJK" });
    tx.inboxMessage.create.mockResolvedValue({});
    codeMock.generateCouponCode.mockReturnValue("ABCDEFGHJK");
  });

  const run = () => runReactivationJob({ now: NOW, env: {} });

  it("si el JobRun del día ya está done no hace nada", async () => {
    prismaMock.jobRun.create.mockRejectedValue(p2002());
    const stats = { checked: 1, issued: 1, skipped: 0, expired: 0, failed: 0 };
    prismaMock.jobRun.findUnique.mockResolvedValue({ status: "done", stats });
    const r = await run();
    expect(r).toEqual({ run_day: "2026-12-17", already_done: true, stats });
    expect(prismaMock.coupon.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.promoOptIn.findMany).not.toHaveBeenCalled();
    expect(prismaMock.jobRun.update).not.toHaveBeenCalled();
  });

  it("reintenta sobre un JobRun failed", async () => {
    prismaMock.jobRun.create.mockRejectedValue(p2002());
    prismaMock.jobRun.findUnique.mockResolvedValue({ status: "failed", stats: null });
    const r = await run();
    expect(r.already_done).toBe(false);
    expect(prismaMock.jobRun.update.mock.calls[0][0].data.status).toBe("running");
    expect(r.stats.issued).toBe(1);
  });

  it("vence cupones emitidos con expires_at <= now", async () => {
    prismaMock.coupon.updateMany.mockResolvedValue({ count: 4 });
    const r = await run();
    expect(prismaMock.coupon.updateMany).toHaveBeenCalledWith({
      where: { status: "issued", expires_at: { lte: NOW } },
      data: { status: "expired" },
    });
    expect(r.stats.expired).toBe(4);
  });

  it("sin opt-ins termina y marca done", async () => {
    prismaMock.promoOptIn.findMany.mockResolvedValue([]);
    const r = await run();
    expect(prismaMock.establishmentCheckIn.groupBy).not.toHaveBeenCalled();
    expect(r.stats).toEqual({ checked: 0, issued: 0, skipped: 0, expired: 0, failed: 0 });
    expect(prismaMock.jobRun.update.mock.calls[0][0].data.status).toBe("done");
  });

  it("consulta visitas tienda por tienda, solo con los clientes con opt-in de esa tienda", async () => {
    prismaMock.promoOptIn.findMany.mockResolvedValue([
      { user_id: "u-1", establishment_id: "e-1" },
      { user_id: "u-2", establishment_id: "e-2" },
      { user_id: "u-3", establishment_id: "e-1" },
    ]);
    prismaMock.establishmentCheckIn.groupBy.mockImplementation(async ({ where }: { where: { establishment_id: string } }) =>
      where.establishment_id === "e-1" ? [{ user_id: "u-1", establishment_id: "e-1", _max: { day: LAST_OK } }] : []
    );
    const r = await run();
    const wheres = prismaMock.establishmentCheckIn.groupBy.mock.calls.map((c) => (c[0] as { where: unknown }).where);
    expect(wheres).toEqual([
      { establishment_id: "e-1", user_id: { in: ["u-1", "u-3"] } },
      { establishment_id: "e-2", user_id: { in: ["u-2"] } },
    ]);
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
    expect(r.stats.checked).toBe(1);
    expect(r.stats.issued).toBe(1);
  });

  it("14 días completos no emite", async () => {
    setVisits(LAST_14);
    const r = await run();
    expect(r.stats.checked).toBe(1);
    expect(r.stats.issued).toBe(0);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("15 días completos emite episodio, cupón e inbox", async () => {
    const r = await run();
    expect(r.stats.issued).toBe(1);
    expect(tx.inactivityEpisode.create.mock.calls[0][0].data).toMatchObject({
      user_id: U,
      establishment_id: E,
      last_visit_day: LAST_OK,
      detected_day: "2026-12-17",
    });
    const coupon = tx.coupon.create.mock.calls[0][0].data;
    expect(coupon).toMatchObject({ episode_id: "ep-1", code: "ABCDEFGHJK", title: "Te extrañamos en Café Luna" });
    expect(coupon.expires_at.getTime()).toBeGreaterThan(NOW.getTime());
    const msg = tx.inboxMessage.create.mock.calls[0][0].data;
    expect(msg).toMatchObject({ user_id: U, kind: "coupon", title: "Te extrañamos en Café Luna", coupon_id: "c-1" });
    expect(msg.body).toContain("Código: ABCDEFGHJK.");
    expect(msg.body).toContain("Úsalo antes del ");
  });

  it("toma la última visita de cargos acreditados si es más reciente", async () => {
    prismaMock.$queryRaw.mockResolvedValue([
      { user_id: U, establishment_id: E, last_at: new Date("2026-12-10T18:00:00Z") },
    ]);
    const r = await run();
    expect(r.stats.checked).toBe(1);
    expect(r.stats.issued).toBe(0);
  });

  it("un episodio existente no emite otra vez", async () => {
    prismaMock.inactivityEpisode.findMany.mockResolvedValue([
      { user_id: U, establishment_id: E, last_visit_day: LAST_OK },
    ]);
    const r = await run();
    expect(r.stats.issued).toBe(0);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("opt-out dentro de la transacción: skipped", async () => {
    tx.promoOptIn.findUnique.mockResolvedValue({ opted_in: false });
    const r = await run();
    expect(r.stats).toMatchObject({ issued: 0, skipped: 1, failed: 0 });
    expect(tx.inactivityEpisode.create).not.toHaveBeenCalled();
  });

  it("visita nueva (check-in) dentro de la transacción: skipped", async () => {
    tx.establishmentCheckIn.aggregate.mockResolvedValue({ _max: { day: "2026-12-16" } });
    const r = await run();
    expect(r.stats).toMatchObject({ issued: 0, skipped: 1 });
    expect(tx.inactivityEpisode.create).not.toHaveBeenCalled();
  });

  it("visita nueva (cargo) dentro de la transacción: skipped", async () => {
    tx.$queryRaw.mockResolvedValue([{ user_id: U, establishment_id: E, last_at: new Date("2026-12-16T18:00:00Z") }]);
    const r = await run();
    expect(r.stats).toMatchObject({ issued: 0, skipped: 1 });
    expect(tx.inactivityEpisode.create).not.toHaveBeenCalled();
  });

  it("P2002 en el episodio: skipped sin cupón", async () => {
    tx.inactivityEpisode.create.mockRejectedValue(p2002());
    const r = await run();
    expect(r.stats).toMatchObject({ issued: 0, skipped: 1, failed: 0 });
    expect(tx.coupon.create).not.toHaveBeenCalled();
  });

  it("colisión de code reintenta con otro código", async () => {
    codeMock.generateCouponCode.mockReturnValueOnce("AAAAAAAAAA").mockReturnValueOnce("BBBBBBBBBB");
    tx.coupon.create
      .mockRejectedValueOnce(p2002())
      .mockResolvedValueOnce({ coupon_id: "c-2", code: "BBBBBBBBBB" });
    const r = await run();
    expect(tx.coupon.create).toHaveBeenCalledTimes(2);
    expect(r.stats.issued).toBe(1);
    expect(tx.inboxMessage.create.mock.calls[0][0].data.body).toContain("BBBBBBBBBB");
  });

  it("tres colisiones seguidas cuentan como failed", async () => {
    tx.coupon.create.mockRejectedValue(p2002());
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await run();
    spy.mockRestore();
    expect(tx.coupon.create).toHaveBeenCalledTimes(3);
    expect(r.stats).toMatchObject({ issued: 0, failed: 1 });
  });

  it("el fallo de un candidato no detiene al resto", async () => {
    prismaMock.promoOptIn.findMany.mockResolvedValue([
      { user_id: "u-1", establishment_id: E },
      { user_id: "u-2", establishment_id: E },
    ]);
    prismaMock.establishmentCheckIn.groupBy.mockResolvedValue([
      { user_id: "u-1", establishment_id: E, _max: { day: LAST_OK } },
      { user_id: "u-2", establishment_id: E, _max: { day: LAST_OK } },
    ]);
    tx.establishment.findUnique.mockRejectedValueOnce(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await run();
    spy.mockRestore();
    expect(r.stats).toMatchObject({ checked: 2, issued: 1, failed: 1 });
    expect(prismaMock.jobRun.update.mock.calls[0][0].data.status).toBe("done");
  });

  it("marca done con stats y finished_at", async () => {
    await run();
    expect(prismaMock.jobRun.update).toHaveBeenCalledWith({
      where: { job_name_run_day: { job_name: "reactivation", run_day: "2026-12-17" } },
      data: {
        status: "done",
        stats: { checked: 1, issued: 1, skipped: 0, expired: 0, failed: 0 },
        finished_at: NOW,
      },
    });
  });

  it("si truena fuera del loop marca failed y relanza", async () => {
    prismaMock.coupon.updateMany.mockRejectedValue(new Error("db caída"));
    await expect(run()).rejects.toThrow("db caída");
    expect(prismaMock.jobRun.update.mock.calls[0][0].data.status).toBe("failed");
  });
});
