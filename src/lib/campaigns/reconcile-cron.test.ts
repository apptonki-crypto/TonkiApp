import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rec = vi.hoisted(() => ({ reconcileCampaign: vi.fn(), listCampaignsToReconcile: vi.fn() }));
vi.mock("src/lib/campaigns/reconcile", () => rec);

import { handleReconcileCron } from "./reconcile-cron";

const SECRET = "secreto-de-prueba-largo";
const req = (token?: string) =>
  new Request("http://x/api/internal/campaigns/reconcile", {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
const okRes = (status: "ok" | "blocked") => ({
  ok: true,
  campaign_status: status === "ok" ? "reconciled" : "blocked",
  reconciliation: { status },
});

describe("handleReconcileCron", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = SECRET;
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it("503 sin CRON_SECRET", async () => {
    delete process.env.CRON_SECRET;
    expect((await handleReconcileCron(req(SECRET))).status).toBe(503);
    expect(rec.listCampaignsToReconcile).not.toHaveBeenCalled();
  });

  it("401 con secreto malo, de otra longitud o ausente", async () => {
    expect((await handleReconcileCron(req("otro-secreto"))).status).toBe(401);
    expect((await handleReconcileCron(req(`${SECRET}x`))).status).toBe(401);
    expect((await handleReconcileCron(req())).status).toBe(401);
    expect(rec.listCampaignsToReconcile).not.toHaveBeenCalled();
  });

  it("cuenta reconciled, blocked y failed, y sigue tras una excepción", async () => {
    rec.listCampaignsToReconcile.mockResolvedValue(["a", "b", "c", "d"]);
    rec.reconcileCampaign
      .mockResolvedValueOnce(okRes("ok"))
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(okRes("blocked"))
      .mockResolvedValueOnce({ ok: false, status: 409, error: "x" });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handleReconcileCron(req(SECRET));
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, checked: 4, reconciled: 1, blocked: 1, failed: 2 });
    expect(rec.reconcileCampaign).toHaveBeenCalledTimes(4);
  });
});
