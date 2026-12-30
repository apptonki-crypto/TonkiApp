import { beforeEach, describe, expect, it, vi } from "vitest";

const gates = vi.hoisted(() => ({
  requireActiveAdminSession: vi.fn(),
  requireActiveMemberAdminSession: vi.fn(),
}));
vi.mock("src/lib/api/requireActiveAdmin", () => gates);
const snap = vi.hoisted(() => ({ approveCampaignSnapshot: vi.fn() }));
vi.mock("src/lib/campaigns/snapshot", () => snap);

import { POST } from "./route";

const HASH = "a".repeat(64);
const call = (body: unknown, id = "camp-1") =>
  POST(
    new Request("http://x/api/admin/campaigns/camp-1/snapshot/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ campaignId: id }) }
  );

describe("POST /api/admin/campaigns/[campaignId]/snapshot/approve", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gates.requireActiveMemberAdminSession.mockResolvedValue({ ok: true, userId: "negocio-1" });
    snap.approveCampaignSnapshot.mockResolvedValue({ ok: true, created: false, snapshot: { status: "approved" } });
  });

  it("200 con el snapshot aprobado", async () => {
    const res = await call({ entries_hash: HASH });
    expect(res.status).toBe(200);
    expect((await res.json()).snapshot.status).toBe("approved");
  });

  it.each([{}, { entries_hash: "abc" }, { entries_hash: "A".repeat(64) }, { entries_hash: 5 }, "no-json"])(
    "400 con hash inválido %j",
    async (body) => {
      const res = await call(body);
      expect(res.status).toBe(400);
      expect(snap.approveCampaignSnapshot).not.toHaveBeenCalled();
    }
  );

  it("usa el adminId de la sesión, no el del cuerpo", async () => {
    await call({ entries_hash: HASH, admin_id: "intruso", adminId: "intruso" }, "camp-9");
    expect(snap.approveCampaignSnapshot).toHaveBeenCalledWith("camp-9", { adminId: "negocio-1", entriesHash: HASH });
  });

  it("propaga 404 y 409", async () => {
    snap.approveCampaignSnapshot.mockResolvedValue({ ok: false, status: 404, error: "No existe." });
    const res = await call({ entries_hash: HASH });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("No existe.");
    snap.approveCampaignSnapshot.mockResolvedValue({ ok: false, status: 409, error: "El cierre cambió." });
    expect((await call({ entries_hash: HASH })).status).toBe(409);
  });

  it("exige membresía (402 del gate)", async () => {
    gates.requireActiveMemberAdminSession.mockResolvedValue({ ok: false, response: new Response(null, { status: 402 }) });
    expect((await call({ entries_hash: HASH })).status).toBe(402);
    expect(snap.approveCampaignSnapshot).not.toHaveBeenCalled();
  });
});
