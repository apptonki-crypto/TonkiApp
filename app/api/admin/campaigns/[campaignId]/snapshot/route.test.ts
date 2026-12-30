import { beforeEach, describe, expect, it, vi } from "vitest";

const gates = vi.hoisted(() => ({
  requireActiveAdminSession: vi.fn(),
  requireActiveMemberAdminSession: vi.fn(),
}));
vi.mock("src/lib/api/requireActiveAdmin", () => gates);
const snap = vi.hoisted(() => ({ freezeCampaignSnapshot: vi.fn(), getCampaignSnapshot: vi.fn() }));
vi.mock("src/lib/campaigns/snapshot", () => snap);

import { GET, POST } from "./route";

const ctx = (id = "camp-1") => ({ params: Promise.resolve({ campaignId: id }) });
const get = (id?: string) => GET(new Request("http://x/api/admin/campaigns/camp-1/snapshot"), ctx(id));
const post = (id?: string) =>
  POST(new Request("http://x/api/admin/campaigns/camp-1/snapshot", { method: "POST" }), ctx(id));

describe("/api/admin/campaigns/[campaignId]/snapshot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gates.requireActiveMemberAdminSession.mockResolvedValue({ ok: true, userId: "negocio-1" });
    snap.getCampaignSnapshot.mockResolvedValue({ ok: true, created: false, snapshot: { snapshot_id: "s1" } });
    snap.freezeCampaignSnapshot.mockResolvedValue({ ok: true, created: true, snapshot: { snapshot_id: "s1" } });
  });

  it("GET devuelve el snapshot con el adminId de la sesión", async () => {
    const res = await get("camp-9");
    expect(res.status).toBe(200);
    expect((await res.json()).snapshot.snapshot_id).toBe("s1");
    expect(snap.getCampaignSnapshot).toHaveBeenCalledWith("camp-9", "negocio-1");
  });

  it("GET propaga 404", async () => {
    snap.getCampaignSnapshot.mockResolvedValue({ ok: false, status: 404, error: "No existe." });
    const res = await get();
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("No existe.");
  });

  it("POST responde 201 si creó el snapshot", async () => {
    const res = await post("camp-9");
    expect(res.status).toBe(201);
    expect(snap.freezeCampaignSnapshot).toHaveBeenCalledWith("camp-9", { adminId: "negocio-1" });
  });

  it("POST responde 200 si ya existía", async () => {
    snap.freezeCampaignSnapshot.mockResolvedValue({ ok: true, created: false, snapshot: { snapshot_id: "s1" } });
    expect((await post()).status).toBe(200);
  });

  it("POST propaga 409", async () => {
    snap.freezeCampaignSnapshot.mockResolvedValue({ ok: false, status: 409, error: "Aún no termina." });
    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Aún no termina.");
  });

  it("exige membresía (402 del gate)", async () => {
    gates.requireActiveMemberAdminSession.mockResolvedValue({ ok: false, response: new Response(null, { status: 402 }) });
    expect((await get()).status).toBe(402);
    expect((await post()).status).toBe(402);
    expect(snap.getCampaignSnapshot).not.toHaveBeenCalled();
    expect(snap.freezeCampaignSnapshot).not.toHaveBeenCalled();
  });

  it("500 si falla inesperadamente", async () => {
    snap.freezeCampaignSnapshot.mockRejectedValue(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post();
    spy.mockRestore();
    expect(res.status).toBe(500);
  });
});
