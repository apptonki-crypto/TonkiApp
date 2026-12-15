import { describe, expect, it } from "vitest";

import { rotateAds } from "./rotation";

const ads = Array.from({ length: 6 }, (_, i) => ({ booking_id: `bk-${i}` }));

describe("rotateAds", () => {
  it("mismo usuario y día: mismo orden (la tira no brinca al recargar)", () => {
    expect(rotateAds(ads, "u-1", "2026-12-14")).toEqual(rotateAds(ads, "u-1", "2026-12-14"));
  });

  it("no pierde ni repite anuncios", () => {
    const ids = rotateAds(ads, "u-1", "2026-12-14").map((a) => a.booking_id);
    expect([...ids].sort()).toEqual(ads.map((a) => a.booking_id));
  });

  it("cambia con el usuario y con el día", () => {
    const base = rotateAds(ads, "u-1", "2026-12-14").map((a) => a.booking_id).join();
    const users = new Set(Array.from({ length: 10 }, (_, i) => rotateAds(ads, `u-${i}`, "2026-12-14").map((a) => a.booking_id).join()));
    expect(users.size).toBeGreaterThan(1);
    expect(rotateAds(ads, "u-1", "2026-12-15").map((a) => a.booking_id).join()).not.toBe(base);
  });

  it("es justa: cada anuncio queda primero con probabilidad parecida", () => {
    const first = new Map<string, number>();
    for (let i = 0; i < 6000; i++) {
      const top = rotateAds(ads, `u-${i}`, "2026-12-14")[0].booking_id;
      first.set(top, (first.get(top) ?? 0) + 1);
    }
    for (const n of first.values()) expect(n).toBeGreaterThan(800); // esperado 1000 cada uno
    expect(first.size).toBe(6);
  });
});
