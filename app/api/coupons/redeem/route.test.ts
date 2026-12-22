import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ getSessionUserId: vi.fn() }));
vi.mock("src/lib/auth/session", () => session);
const db = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
vi.mock("src/lib/db", () => ({ default: db }));
const adminGate = vi.hoisted(() => ({ requireActiveMemberAdminSession: vi.fn() }));
vi.mock("src/lib/api/requireActiveAdmin", () => adminGate);
const staffGate = vi.hoisted(() => ({ requireActiveStaffSession: vi.fn() }));
vi.mock("src/lib/api/requireActiveStaff", () => staffGate);
const redeem = vi.hoisted(() => ({ redeemCoupon: vi.fn() }));
vi.mock("src/lib/coupons/redeem", () => redeem);

import { POST } from "./route";

const call = (body: unknown = { code: "ABC234" }) =>
  POST(new Request("http://x/api/coupons/redeem", { method: "POST", body: JSON.stringify(body) }));

describe("POST /api/coupons/redeem", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.getSessionUserId.mockResolvedValue("u1");
    db.user.findUnique.mockResolvedValue({ type: "admin" });
    adminGate.requireActiveMemberAdminSession.mockResolvedValue({ ok: true, userId: "u1" });
    staffGate.requireActiveStaffSession.mockResolvedValue({ ok: true, userId: "u1", adminId: "neg", establishmentId: "e1" });
    redeem.redeemCoupon.mockResolvedValue({ ok: true, coupon: { coupon_id: "c1" } });
  });

  it("admin: actor con adminId = userId", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).coupon.coupon_id).toBe("c1");
    expect(redeem.redeemCoupon).toHaveBeenCalledWith("ABC234", { userId: "u1", adminId: "u1" });
  });

  it("staff: actor con su negocio y local", async () => {
    db.user.findUnique.mockResolvedValue({ type: "staff" });
    await call();
    expect(redeem.redeemCoupon).toHaveBeenCalledWith("ABC234", { userId: "u1", adminId: "neg", establishmentId: "e1" });
  });

  it("403 para clientes", async () => {
    db.user.findUnique.mockResolvedValue({ type: "user" });
    const res = await call();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Solo el negocio o sus meseros canjean cupones.");
    expect(redeem.redeemCoupon).not.toHaveBeenCalled();
  });

  it("401 sin sesión", async () => {
    session.getSessionUserId.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
  });

  it("402 si el gate del admin lo niega", async () => {
    adminGate.requireActiveMemberAdminSession.mockResolvedValue({ ok: false, response: new Response(null, { status: 402 }) });
    expect((await call()).status).toBe(402);
  });

  it("400 con cuerpo inválido", async () => {
    expect((await call({})).status).toBe(400);
  });

  it("propaga 404 y 409", async () => {
    redeem.redeemCoupon.mockResolvedValue({ ok: false, status: 409, error: "Ese cupón ya se usó." });
    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Ese cupón ya se usó.");
    redeem.redeemCoupon.mockResolvedValue({ ok: false, status: 404, error: "Ese cupón no existe." });
    expect((await call()).status).toBe(404);
  });

  it("500 si falla", async () => {
    redeem.redeemCoupon.mockRejectedValue(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call();
    spy.mockRestore();
    expect(res.status).toBe(500);
  });
});
