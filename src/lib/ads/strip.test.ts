import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({ listLiveAds: vi.fn() }));
vi.mock("src/lib/ads/queries", () => queries);

import { clearLiveAdsCache, LIVE_ADS_CACHE_MS, loadStrip } from "./strip";

const NOW = new Date("2026-12-14T18:00:00Z");
const live = (i: number, over: Record<string, unknown> = {}) => ({
  booking_id: `bk-${i}`,
  placement_id: "pl-1",
  establishment_id: `est-${i}`,
  target_type: "establishment",
  target_post_id: null,
  title: `Anuncio ${i}`,
  image_url: null,
  start_day: "2026-12-14",
  end_day: "2026-12-14",
  establishment: { name: `Local ${i}`, avatar_url: `https://x/${i}.png` },
  ...over,
});

describe("loadStrip: anuncios elegibles de la tira", () => {
  beforeEach(() => {
    clearLiveAdsCache();
    queries.listLiveAds.mockReset();
  });

  it("caché de 30 s: varias cargas de la tira hacen una sola consulta", async () => {
    queries.listLiveAds.mockResolvedValue([live(1)]);
    await Promise.all([1, 2, 3].map((n) => loadStrip("feed_sponsored_strip", `u-${n}`, 10, NOW)));
    await loadStrip("feed_sponsored_strip", "u-4", 10, new Date(NOW.getTime() + LIVE_ADS_CACHE_MS - 1));
    expect(queries.listLiveAds).toHaveBeenCalledTimes(1);
    await loadStrip("feed_sponsored_strip", "u-1", 10, new Date(NOW.getTime() + LIVE_ADS_CACHE_MS));
    expect(queries.listLiveAds).toHaveBeenCalledTimes(2);
  });

  it("un error no se queda en caché", async () => {
    queries.listLiveAds.mockRejectedValueOnce(new Error("db")).mockResolvedValueOnce([live(1)]);
    await expect(loadStrip("feed_sponsored_strip", "u-1", 10, NOW)).rejects.toThrow("db");
    expect((await loadStrip("feed_sponsored_strip", "u-1", 10, NOW)).total).toBe(1);
  });

  beforeEach(() => vi.clearAllMocks());

  it("pide las vivas del día en CDMX y recorta después de rotar", async () => {
    queries.listLiveAds.mockResolvedValue(Array.from({ length: 5 }, (_, i) => live(i)));
    const r = await loadStrip("feed_sponsored_strip", "u-1", 3, NOW);
    expect(queries.listLiveAds).toHaveBeenCalledWith("feed_sponsored_strip", "2026-12-14");
    expect(r).toMatchObject({ day: "2026-12-14", total: 5 });
    expect(r.ads).toHaveLength(3);
  });

  it("anuncio a una oferta lleva al post; si se borró la oferta, lleva al local", async () => {
    queries.listLiveAds.mockResolvedValue([
      live(1, { target_type: "post", target_post_id: "post-1" }),
      live(2, { target_type: "post", target_post_id: null }),
    ]);
    const r = await loadStrip("feed_sponsored_strip", "u-1", 10, NOW);
    const byId = Object.fromEntries(r.ads.map((a) => [a.booking_id, a.target]));
    expect(byId["bk-1"]).toEqual({ type: "post", post_id: "post-1" });
    expect(byId["bk-2"]).toEqual({ type: "establishment" });
  });

  it("sin imagen propia usa el avatar del local", async () => {
    queries.listLiveAds.mockResolvedValue([live(1)]);
    expect((await loadStrip("feed_sponsored_strip", "u-1", 10, NOW)).ads[0].image_url).toBe("https://x/1.png");
  });

  it("sin anuncios vivos: lista vacía", async () => {
    queries.listLiveAds.mockResolvedValue([]);
    expect(await loadStrip("feed_sponsored_strip", "u-1", 10, NOW)).toMatchObject({ total: 0, ads: [] });
  });
});
