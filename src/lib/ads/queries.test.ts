import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const prismaMock = vi.hoisted(() => ({
  adBooking: { findMany: vi.fn(), updateMany: vi.fn() },
  adPlacement: { findUnique: vi.fn() },
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { expireStaleBookings, listAdminBookings, listLiveAds, loadAvailability } from "./queries";

const NOW = new Date("2026-12-13T18:00:00Z");

describe("reservas sin pagar o vencidas no se muestran", () => {
  beforeEach(() => vi.clearAllMocks());

  it("la tira solo pide confirmadas dentro de sus fechas", async () => {
    prismaMock.adBooking.findMany.mockResolvedValue([]);
    await listLiveAds("feed_sponsored_strip", "2026-12-16");
    expect(prismaMock.adBooking.findMany.mock.calls[0][0].where).toEqual({
      placement: { code: "feed_sponsored_strip", active: true },
      status: "confirmed",
      start_day: { lte: "2026-12-16" },
      end_day: { gte: "2026-12-16" },
    });
  });

  it("listar mis reservas no escribe en la base y muestra como vencidas las sin pagar pasadas", async () => {
    prismaMock.adBooking.findMany.mockResolvedValue([
      {
        booking_id: "bk-1",
        establishment_id: "est-1",
        start_day: "2026-12-15",
        end_day: "2026-12-17",
        days: 3,
        price_per_day: new Prisma.Decimal("1"),
        amount: new Prisma.Decimal("3"),
        target_type: "establishment",
        target_post_id: null,
        title: "QA",
        image_url: null,
        status: "awaiting_payment",
        hold_expires_at: new Date(NOW.getTime() - 1),
        pay_asset_code: "XLM",
        pay_tx_hash: null,
        pay_confirmed_at: null,
        created_at: NOW,
        placement: { code: "feed_sponsored_strip", price_asset_code: "XLM" },
      },
    ]);
    const list = await listAdminBookings("negocio-1", NOW);
    expect(prismaMock.adBooking.updateMany).not.toHaveBeenCalled();
    expect(list[0].status).toBe("expired");
  });

  it("vence las reservas sin pagar cuyo apartado ya pasó", async () => {
    prismaMock.adBooking.updateMany.mockResolvedValue({ count: 2 });
    expect(await expireStaleBookings(NOW)).toBe(2);
    expect(prismaMock.adBooking.updateMany).toHaveBeenCalledWith({
      where: { status: "awaiting_payment", hold_expires_at: { lte: NOW } },
      data: { status: "expired" },
    });
  });

  it("el calendario solo cuenta confirmadas y apartados vigentes; días pasados no se pueden reservar", async () => {
    prismaMock.adPlacement.findUnique.mockResolvedValue({
      placement_id: "pl-1",
      code: "feed_sponsored_strip",
      active: true,
      price_per_day: new Prisma.Decimal("1"),
      capacity_per_day: null,
    });
    prismaMock.adBooking.findMany.mockResolvedValue([{ start_day: "2026-12-13", end_day: "2026-12-14" }]);
    const r = await loadAvailability("feed_sponsored_strip", "2026-12-12", "2026-12-14", NOW);
    expect(prismaMock.adBooking.findMany.mock.calls[0][0].where.OR).toEqual([
      { status: "confirmed" },
      { status: "awaiting_payment", hold_expires_at: { gt: NOW } },
    ]);
    expect(r.ok && r.days.map((d) => [d.day, d.booked, d.available])).toEqual([
      ["2026-12-12", 0, false],
      ["2026-12-13", 1, true],
      ["2026-12-14", 1, true],
    ]);
  });
});
