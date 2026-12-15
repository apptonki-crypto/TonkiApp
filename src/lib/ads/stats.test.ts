import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  adEvent: { groupBy: vi.fn() },
  adBooking: { findMany: vi.fn() },
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { loadAdminAdStats } from "./stats";

const b = (id: string, placement = "pl-1", code = "feed_sponsored_strip") => ({
  booking_id: id,
  placement_id: placement,
  title: id,
  start_day: "2026-12-14",
  end_day: "2026-12-16",
  placement: { code },
});

describe("loadAdminAdStats", () => {
  beforeEach(() => vi.clearAllMocks());

  it("suma por reserva y por placement, con CTR", async () => {
    prismaMock.adEvent.groupBy.mockResolvedValue([
      { booking_id: "bk-1", type: "impression", _count: { _all: 100 } },
      { booking_id: "bk-1", type: "click", _count: { _all: 5 } },
      { booking_id: "bk-2", type: "impression", _count: { _all: 50 } },
    ]);
    prismaMock.adBooking.findMany.mockResolvedValue([b("bk-1"), b("bk-2")]);
    const r = await loadAdminAdStats("negocio-1", {});
    expect(r.bookings).toEqual([
      expect.objectContaining({ booking_id: "bk-1", impressions: 100, clicks: 5, ctr: 0.05 }),
      expect.objectContaining({ booking_id: "bk-2", impressions: 50, clicks: 0, ctr: 0 }),
    ]);
    expect(r.placements).toEqual([
      { placement_id: "pl-1", placement_code: "feed_sponsored_strip", impressions: 150, clicks: 5, ctr: 0.0333 },
    ]);
  });

  it("solo mis anuncios confirmados que cruzan el rango; cuenta por ids sin filtro de relación", async () => {
    prismaMock.adEvent.groupBy.mockResolvedValue([]);
    prismaMock.adBooking.findMany.mockResolvedValue([b("bk-1")]);
    const r = await loadAdminAdStats("negocio-1", { from: "2026-12-01", to: "2026-12-31" });
    expect(prismaMock.adBooking.findMany.mock.calls[0][0].where).toEqual({
      admin_id: "negocio-1",
      status: "confirmed",
      start_day: { lte: "2026-12-31" },
      end_day: { gte: "2026-12-01" },
    });
    expect(prismaMock.adEvent.groupBy.mock.calls[0][0].where).toEqual({
      booking_id: { in: ["bk-1"] },
      day: { gte: "2026-12-01", lte: "2026-12-31" },
    });
    expect(r.bookings[0]).toMatchObject({ impressions: 0, clicks: 0, ctr: null });
  });

  it("sin anuncios: no consulta eventos", async () => {
    prismaMock.adBooking.findMany.mockResolvedValue([]);
    expect(await loadAdminAdStats("negocio-1", {})).toEqual({ placements: [], bookings: [] });
    expect(prismaMock.adEvent.groupBy).not.toHaveBeenCalled();
  });

  it("clics sin impresiones: CTR null", async () => {
    prismaMock.adEvent.groupBy.mockResolvedValue([{ booking_id: "bk-1", type: "click", _count: { _all: 2 } }]);
    prismaMock.adBooking.findMany.mockResolvedValue([b("bk-1")]);
    expect((await loadAdminAdStats("negocio-1", {})).bookings[0].ctr).toBeNull();
  });
});
