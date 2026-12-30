import { describe, expect, it } from "vitest";

import {
  couponExpiresAt,
  episodeKey,
  fullDaysWithoutVisit,
  mergeLastVisits,
  pickReactivationCandidates,
  type LastVisit,
} from "./reactivation-math";

const v = (user_id: string, establishment_id: string, last_visit_day: string): LastVisit => ({
  user_id,
  establishment_id,
  last_visit_day,
});

describe("fullDaysWithoutVisit", () => {
  it("cuenta días completos sin contar los extremos", () => {
    expect(fullDaysWithoutVisit("2026-12-01", "2026-12-16")).toBe(14);
    expect(fullDaysWithoutVisit("2026-12-01", "2026-12-17")).toBe(15);
  });
  it("mismo día y día siguiente dan 0", () => {
    expect(fullDaysWithoutVisit("2026-12-01", "2026-12-01")).toBe(0);
    expect(fullDaysWithoutVisit("2026-12-01", "2026-12-02")).toBe(0);
  });
  it("cruza mes y año", () => {
    expect(fullDaysWithoutVisit("2026-12-20", "2027-01-05")).toBe(15);
    expect(fullDaysWithoutVisit("2026-01-25", "2026-02-10")).toBe(15);
  });
});

describe("pickReactivationCandidates", () => {
  const base = { today: "2026-12-17", gapDays: 15, existingEpisodeKeys: new Set<string>() };

  it("día 14 no, día 15 sí, 40 sí una vez", () => {
    const lastVisits = [v("u14", "e1", "2026-12-02"), v("u15", "e1", "2026-12-01"), v("u40", "e1", "2026-11-06")];
    const r = pickReactivationCandidates({ ...base, lastVisits });
    expect(r.map((x) => x.user_id)).toEqual(["u15", "u40"]);
  });

  it("excluye episodio existente", () => {
    const x = v("u1", "e1", "2026-12-01");
    const r = pickReactivationCandidates({ ...base, lastVisits: [x], existingEpisodeKeys: new Set([episodeKey(x)]) });
    expect(r).toEqual([]);
  });

  it("nueva última visita es otro episodio, candidato solo tras 15 días", () => {
    const old = v("u1", "e1", "2026-12-01");
    const keys = new Set([episodeKey(old)]);
    const back = v("u1", "e1", "2026-12-10");
    expect(pickReactivationCandidates({ ...base, today: "2026-12-24", lastVisits: [back], existingEpisodeKeys: keys })).toEqual([]);
    expect(pickReactivationCandidates({ ...base, today: "2026-12-26", lastVisits: [back], existingEpisodeKeys: keys })).toEqual([back]);
  });

  it("orden estable por tienda y cliente", () => {
    const lastVisits = [v("b", "e2", "2026-11-01"), v("b", "e1", "2026-11-01"), v("a", "e2", "2026-11-01")];
    expect(pickReactivationCandidates({ ...base, lastVisits }).map((x) => `${x.establishment_id}${x.user_id}`)).toEqual([
      "e1b",
      "e2a",
      "e2b",
    ]);
  });
});

describe("mergeLastVisits", () => {
  it("toma el día mayor por cliente y tienda", () => {
    const r = mergeLastVisits([
      v("u1", "e1", "2026-12-01"),
      v("u1", "e1", "2026-12-09"),
      v("u1", "e1", "2026-12-05"),
      v("u1", "e2", "2026-11-01"),
    ]);
    expect(r).toHaveLength(2);
    expect(r).toContainEqual(v("u1", "e1", "2026-12-09"));
    expect(r).toContainEqual(v("u1", "e2", "2026-11-01"));
  });
});

describe("couponExpiresAt", () => {
  it("suma días de 24h", () => {
    const now = new Date("2026-12-17T10:00:00.000Z");
    expect(couponExpiresAt(now, 7).toISOString()).toBe("2026-12-24T10:00:00.000Z");
  });
});
