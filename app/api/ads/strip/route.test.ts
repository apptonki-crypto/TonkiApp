import { beforeEach, describe, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({ requireActiveViewerSession: vi.fn() }));
vi.mock("src/lib/ads/viewer", () => viewer);
const strip = vi.hoisted(() => ({ loadStrip: vi.fn() }));
vi.mock("src/lib/ads/strip", () => strip);

import { GET } from "./route";

const get = (qs = "") => GET(new Request(`http://x/api/ads/strip${qs}`));

describe("GET /api/ads/strip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    viewer.requireActiveViewerSession.mockResolvedValue({ ok: true, userId: "u-1" });
    strip.loadStrip.mockResolvedValue({ placement: "feed_sponsored_strip", day: "2026-12-14", total: 0, ads: [] });
  });

  it("usa la tira del feed y 10 anuncios por defecto; no se guarda en cachés compartidos", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(strip.loadStrip).toHaveBeenCalledWith("feed_sponsored_strip", "u-1", 10);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("limit fuera de 1–20: 400", async () => {
    expect((await get("?limit=0")).status).toBe(400);
    expect((await get("?limit=21")).status).toBe(400);
  });
});
