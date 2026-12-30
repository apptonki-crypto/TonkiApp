import { beforeEach, describe, expect, it, vi } from "vitest";

const gates = vi.hoisted(() => ({
  requireActiveAdminSession: vi.fn(),
  requireActiveMemberAdminSession: vi.fn(),
}));
vi.mock("src/lib/api/requireActiveAdmin", () => gates);
const rec = vi.hoisted(() => ({ reconcileCampaign: vi.fn() }));
vi.mock("src/lib/campaigns/reconcile", () => rec);

import { POST } from "./route";

const call = (id = "camp-1") =>
  POST(new Request("http://x/api/admin/campaigns/camp-1/reconcile", { method: "POST" }), {
    params: Promise.resolve({ campaignId: id }),
  });

describe("POST /api/admin/campaigns/[campaignId]/reconcile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gates.requireActiveMemberAdminSession.mockResolvedValue({ ok: true, userId: "negocio-1" });
    rec.reconcileCampaign.mockResolvedValue({
      ok: true,
      campaign_status: "reconciled",
      reconciliation: { status: "ok" },
    });
  });

  it("200 con el estado y la conciliación", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.campaign_status).toBe("reconciled");
    expect(json.reconciliation.status).toBe("ok");
  });

  it("pasa el adminId de la sesión", async () => {
    await call("camp-9");
    expect(rec.reconcileCampaign).toHaveBeenCalledWith("camp-9", { adminId: "negocio-1" });
  });

  it("propaga 409 y 404", async () => {
    rec.reconcileCampaign.mockResolvedValue({ ok: false, status: 409, error: "Aún no termina." });
    expect((await call()).status).toBe(409);
    rec.reconcileCampaign.mockResolvedValue({ ok: false, status: 404, error: "No existe." });
    const res = await call();
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("No existe.");
  });

  it("exige membresía (402 del gate)", async () => {
    gates.requireActiveMemberAdminSession.mockResolvedValue({ ok: false, response: new Response(null, { status: 402 }) });
    expect((await call()).status).toBe(402);
    expect(rec.reconcileCampaign).not.toHaveBeenCalled();
  });

  it("500 si falla inesperadamente", async () => {
    rec.reconcileCampaign.mockRejectedValue(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call();
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("No se pudo conciliar el campaign");
  });
});
