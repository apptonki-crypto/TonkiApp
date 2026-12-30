import { beforeEach, describe, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({ requireActiveViewerSession: vi.fn() }));
vi.mock("src/lib/ads/viewer", () => viewer);
const tracking = vi.hoisted(() => ({ recordAdEvents: vi.fn() }));
vi.mock("src/lib/ads/tracking", () => tracking);

import { POST } from "./route";

const post = (b: unknown) =>
  POST(new Request("http://x/api/ads/events", { method: "POST", body: JSON.stringify(b) }));
const ev = { booking_id: "5b0f3c1e-7a2d-4c1e-9f3a-1d2e3f4a5b6c", type: "impression" };

describe("POST /api/ads/events", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    viewer.requireActiveViewerSession.mockResolvedValue({ ok: true, userId: "u-1" });
    tracking.recordAdEvents.mockResolvedValue({ recorded: 1, duplicates: 0, ignored: 0 });
  });

  it("registra con el usuario de la sesión, no uno del cuerpo", async () => {
    const res = await post({ events: [ev], user_id: "otro" });
    expect(res.status).toBe(200);
    expect(tracking.recordAdEvents).toHaveBeenCalledWith("u-1", [ev]);
  });

  it("normaliza el id a minúsculas e invalida lo que no es UUID", async () => {
    await post({ events: [{ ...ev, booking_id: ev.booking_id.toUpperCase() }] });
    expect(tracking.recordAdEvents).toHaveBeenCalledWith("u-1", [ev]);
    expect((await post({ events: [{ ...ev, booking_id: "bk-1" }] })).status).toBe(400);
  });

  it("tipo desconocido, lote vacío o de más de 20: 400 sin escribir", async () => {
    for (const body of [
      { events: [{ ...ev, type: "view" }] },
      { events: [] },
      { events: Array.from({ length: 21 }, () => ev) },
    ]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(tracking.recordAdEvents).not.toHaveBeenCalled();
  });

  it("sin sesión: responde lo que diga el gate", async () => {
    viewer.requireActiveViewerSession.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await post({ events: [ev] })).status).toBe(401);
  });
});
