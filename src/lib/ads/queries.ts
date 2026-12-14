import prisma from "src/lib/db";
import {
  AD_BOOKING_AWAITING,
  AD_BOOKING_CONFIRMED,
  AD_BOOKING_EXPIRED,
  AD_MAX_DAYS,
  AD_MAX_START_AHEAD_DAYS,
} from "src/lib/ads/config";
import { addDays, daysInclusive, todayKey } from "src/lib/ads/days";
import { countPerDay, occupyingWhere } from "src/lib/ads/occupancy";
import type { AdBookingView, AvailabilityDay } from "src/lib/ads/types";
import { bookingViewSelect, toBookingView } from "src/lib/ads/view";

/**
 * Marca como vencidas las reservas sin pagar cuyo apartado ya pasó. Es limpieza, no
 * corrección: el estado real ya se calcula al leer (`effectiveBookingStatus`) y la ocupación
 * filtra por `hold_expires_at`. Para un job programado, no para una petición GET.
 */
export async function expireStaleBookings(now: Date): Promise<number> {
  const r = await prisma.adBooking.updateMany({
    where: { status: AD_BOOKING_AWAITING, hold_expires_at: { lte: now } },
    data: { status: AD_BOOKING_EXPIRED },
  });
  return r.count;
}

export async function listActivePlacements() {
  const rows = await prisma.adPlacement.findMany({
    where: { active: true },
    orderBy: { code: "asc" },
  });
  return rows.map((p) => ({
    code: p.code,
    name: p.name,
    price_per_day: p.price_per_day.toFixed(7),
    asset_code: p.price_asset_code,
    capacity_per_day: p.capacity_per_day,
  }));
}

/** Solo lectura: un GET no escribe. El estado vencido se deriva en `toBookingView`. */
export async function listAdminBookings(adminId: string, now: Date): Promise<AdBookingView[]> {
  const rows = await prisma.adBooking.findMany({
    where: { admin_id: adminId },
    orderBy: { created_at: "desc" },
    take: 100,
    select: bookingViewSelect,
  });
  return rows.map((r) => toBookingView(r, now));
}

const MAX_RANGE_DAYS = 120;

export type AvailabilityResult =
  | { ok: true; placement: string; days: AvailabilityDay[] }
  | { ok: false; status: number; error: string };

/** Calendario de un placement: precio y lugar por día. Pasado y apartados vencidos no cuentan. */
export async function loadAvailability(
  placementCode: string,
  from: string,
  to: string,
  now: Date
): Promise<AvailabilityResult> {
  if (to < from) return { ok: false, status: 400, error: "La fecha final va antes de la inicial." };
  if (daysInclusive(from, to) > MAX_RANGE_DAYS) {
    return { ok: false, status: 400, error: `Consulta como máximo ${MAX_RANGE_DAYS} días.` };
  }
  const placement = await prisma.adPlacement.findUnique({ where: { code: placementCode } });
  if (!placement || !placement.active) {
    return { ok: false, status: 404, error: "Ese espacio de anuncio no existe." };
  }
  const taken = await prisma.adBooking.findMany({
    where: occupyingWhere(placement.placement_id, from, to, now),
    select: { start_day: true, end_day: true },
  });
  const counts = countPerDay(taken, from, to);
  const today = todayKey(now);
  // Último día que puede cubrir una reserva: inicio más lejano + duración máxima.
  const lastBookable = addDays(today, AD_MAX_START_AHEAD_DAYS + AD_MAX_DAYS - 1);
  const capacity = placement.capacity_per_day;
  return {
    ok: true,
    placement: placement.code,
    days: [...counts.entries()].map(([day, booked]) => ({
      day,
      price_per_day: placement.price_per_day.toFixed(7),
      booked,
      capacity,
      available:
        day >= today && day <= lastBookable && (capacity === null || booked < capacity),
    })),
  };
}

/**
 * Anuncios que se muestran un día: confirmados y dentro de sus fechas.
 * Sin pagar, vencidos o cancelados nunca salen. Lo usa la tira patrocinada.
 */
export async function listLiveAds(placementCode: string, day: string) {
  return prisma.adBooking.findMany({
    where: {
      placement: { code: placementCode, active: true },
      status: AD_BOOKING_CONFIRMED,
      start_day: { lte: day },
      end_day: { gte: day },
    },
    orderBy: { pay_confirmed_at: "asc" },
    select: {
      booking_id: true,
      placement_id: true,
      establishment_id: true,
      target_type: true,
      target_post_id: true,
      title: true,
      image_url: true,
      start_day: true,
      end_day: true,
      establishment: { select: { name: true, avatar_url: true } },
    },
  });
}
