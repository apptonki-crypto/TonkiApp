import { AD_BOOKING_CONFIRMED, AD_EVENT_CLICK, AD_EVENT_IMPRESSION } from "src/lib/ads/config";
import prisma from "src/lib/db";

export type AdStatsRow = {
  impressions: number;
  clicks: number;
  /** clics / impresiones, 0–1, con 4 decimales; null sin impresiones. */
  ctr: number | null;
};

export type AdStats = {
  placements: (AdStatsRow & { placement_id: string; placement_code: string })[];
  bookings: (AdStatsRow & {
    booking_id: string;
    placement_code: string;
    title: string;
    start_day: string;
    end_day: string;
  })[];
};

const ctr = (impressions: number, clicks: number) =>
  impressions > 0 ? Math.round((clicks / impressions) * 10_000) / 10_000 : null;

/**
 * Impresiones y clics únicos (usuario-día) de los anuncios confirmados de un negocio que se
 * cruzan con el rango, por placement y por reserva. Un anuncio sin eventos sale en 0.
 * Dos consultas en serie y sin filtros por relación: la segunda entra directo al índice
 * (booking_id, type, day) de AdEvent.
 */
export async function loadAdminAdStats(
  adminId: string,
  range: { from?: string; to?: string }
): Promise<AdStats> {
  const bookings = await prisma.adBooking.findMany({
    where: {
      admin_id: adminId,
      status: AD_BOOKING_CONFIRMED,
      ...(range.to ? { start_day: { lte: range.to } } : {}),
      ...(range.from ? { end_day: { gte: range.from } } : {}),
    },
    select: {
      booking_id: true,
      placement_id: true,
      title: true,
      start_day: true,
      end_day: true,
      placement: { select: { code: true } },
    },
    orderBy: { start_day: "desc" },
  });
  if (bookings.length === 0) return { placements: [], bookings: [] };

  const day =
    range.from || range.to
      ? { day: { ...(range.from ? { gte: range.from } : {}), ...(range.to ? { lte: range.to } : {}) } }
      : {};
  const grouped = await prisma.adEvent.groupBy({
    by: ["booking_id", "type"],
    where: { booking_id: { in: bookings.map((b) => b.booking_id) }, ...day },
    _count: { _all: true },
  });

  const counts = new Map<string, { impressions: number; clicks: number }>();
  for (const g of grouped) {
    const c = counts.get(g.booking_id) ?? { impressions: 0, clicks: 0 };
    if (g.type === AD_EVENT_IMPRESSION) c.impressions += g._count._all;
    if (g.type === AD_EVENT_CLICK) c.clicks += g._count._all;
    counts.set(g.booking_id, c);
  }

  const byPlacement = new Map<string, { placement_code: string; impressions: number; clicks: number }>();
  const bookingRows = bookings.map((b) => {
    const c = counts.get(b.booking_id) ?? { impressions: 0, clicks: 0 };
    const p = byPlacement.get(b.placement_id) ?? { placement_code: b.placement.code, impressions: 0, clicks: 0 };
    p.impressions += c.impressions;
    p.clicks += c.clicks;
    byPlacement.set(b.placement_id, p);
    return {
      booking_id: b.booking_id,
      placement_code: b.placement.code,
      title: b.title,
      start_day: b.start_day,
      end_day: b.end_day,
      ...c,
      ctr: ctr(c.impressions, c.clicks),
    };
  });

  return {
    placements: [...byPlacement].map(([placement_id, p]) => ({ placement_id, ...p, ctr: ctr(p.impressions, p.clicks) })),
    bookings: bookingRows,
  };
}
