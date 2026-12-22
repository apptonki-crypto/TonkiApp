import { beforeEach, describe, expect, it, vi } from "vitest";

const gates = vi.hoisted(() => ({
  requireActiveAdminSession: vi.fn(),
  requireActiveMemberAdminSession: vi.fn(),
}));
vi.mock("src/lib/api/requireActiveAdmin", () => gates);
const create = vi.hoisted(() => ({ createCampaign: vi.fn() }));
vi.mock("src/lib/campaigns/create", () => create);
vi.mock("src/lib/campaigns/queries", () => ({ listAdminCampaigns: vi.fn(async () => []) }));

import { POST } from "./route";

const body = {
  name: "Diciembre",
  budget_amount: "100",
  start_day: "2026-12-15",
  end_day: "2026-12-31",
  max_winners: 10,
  idempotency_key: "camp-abc-123",
};
const post = (b: unknown) =>
  POST(new Request("http://x/api/admin/campaigns", { method: "POST", body: JSON.stringify(b) }));

describe("POST /api/admin/campaigns", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gates.requireActiveMemberAdminSession.mockResolvedValue({ ok: true, userId: "negocio-1" });
    create.createCampaign.mockResolvedValue({ ok: true, created: true, campaign: { campaign_id: "c" }, ad: null });
  });

  it("201 al crear; 200 al repetir la llave", async () => {
    expect((await post(body)).status).toBe(201);
    create.createCampaign.mockResolvedValue({ ok: true, created: false, campaign: { campaign_id: "c" }, ad: null });
    expect((await post(body)).status).toBe(200);
  });

  it("exige membresía (402 del gate)", async () => {
    gates.requireActiveMemberAdminSession.mockResolvedValue({ ok: false, response: new Response(null, { status: 402 }) });
    expect((await post(body)).status).toBe(402);
    expect(create.createCampaign).not.toHaveBeenCalled();
  });

  it("monto con más de 7 decimales o sin llave: 400", async () => {
    expect((await post({ ...body, budget_amount: "1.123456789" })).status).toBe(400);
    expect((await post({ ...body, idempotency_key: undefined })).status).toBe(400);
  });
});
