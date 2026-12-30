import { beforeEach, describe, expect, it, vi } from "vitest";

const gates = vi.hoisted(() => ({
  requireActiveAdminSession: vi.fn(),
  requireActiveMemberAdminSession: vi.fn(),
}));
vi.mock("src/lib/api/requireActiveAdmin", () => gates);
const booking = vi.hoisted(() => ({ createAdBooking: vi.fn() }));
vi.mock("src/lib/ads/booking", () => booking);
vi.mock("src/lib/ads/queries", () => ({ listAdminBookings: vi.fn(async () => []) }));

import { POST } from "./route";

const body = {
  start_day: "2026-12-15",
  end_day: "2026-12-17",
  title: "2x1 en cafés",
  idempotency_key: "compra-abc-123",
};
const post = (b: unknown) =>
  POST(new Request("http://x/api/admin/ads/bookings", { method: "POST", body: JSON.stringify(b) }));

describe("POST /api/admin/ads/bookings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gates.requireActiveAdminSession.mockResolvedValue({ ok: true, userId: "negocio-1" });
    booking.createAdBooking.mockResolvedValue({ ok: true, created: true, booking: { booking_id: "bk-1" }, intent: null });
  });

  it("un negocio sin membresía puede comprar: usa la sesión de negocio, no la de miembro", async () => {
    const res = await post(body);
    expect(res.status).toBe(201);
    expect(gates.requireActiveAdminSession).toHaveBeenCalled();
    expect(gates.requireActiveMemberAdminSession).not.toHaveBeenCalled();
  });

  it("repetir la compra con la misma llave responde 200 (misma reserva)", async () => {
    booking.createAdBooking.mockResolvedValue({ ok: true, created: false, booking: { booking_id: "bk-1" }, intent: null });
    expect((await post(body)).status).toBe(200);
  });

  it("sin llave de idempotencia: 400 y no reserva", async () => {
    const res = await post({ ...body, idempotency_key: undefined });
    expect(res.status).toBe(400);
    expect(booking.createAdBooking).not.toHaveBeenCalled();
  });

  it("anuncio a una oferta sin decir cuál: 400", async () => {
    expect((await post({ ...body, target_type: "post" })).status).toBe(400);
  });

  it("sin sesión de negocio: responde lo que diga el gate", async () => {
    gates.requireActiveAdminSession.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ success: false }), { status: 403 }),
    });
    expect((await post(body)).status).toBe(403);
  });
});
