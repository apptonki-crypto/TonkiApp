import { AD_BOOKING_AWAITING, AD_BOOKING_CONFIRMED } from "src/lib/ads/config";
import { listDays } from "src/lib/ads/days";

type Span = { start_day: string; end_day: string };

/** Una reserva confirmada se muestra del primer al último día, inclusive. */
export function isBookingLiveOn(
  booking: Span & { status: string },
  day: string
): boolean {
  return (
    booking.status === AD_BOOKING_CONFIRMED &&
    booking.start_day <= day &&
    day <= booking.end_day
  );
}

/**
 * Ocupa lugar: confirmada, o sin pagar con el apartado vigente.
 * Una sin pagar vencida no ocupa ni se muestra.
 */
export function occupiesSlot(
  booking: { status: string; hold_expires_at: Date },
  now: Date
): boolean {
  if (booking.status === AD_BOOKING_CONFIRMED) return true;
  return booking.status === AD_BOOKING_AWAITING && booking.hold_expires_at.getTime() > now.getTime();
}

/** Cuántas reservas caen en cada día de [from, to]. */
export function countPerDay(bookings: Span[], from: string, to: string): Map<string, number> {
  const counts = new Map(listDays(from, to).map((d) => [d, 0]));
  for (const b of bookings) {
    for (const day of counts.keys()) {
      if (b.start_day <= day && day <= b.end_day) counts.set(day, (counts.get(day) ?? 0) + 1);
    }
  }
  return counts;
}

/** Filtro Prisma de reservas que se cruzan con [from, to] y ocupan lugar. */
export function occupyingWhere(placementId: string, from: string, to: string, now: Date) {
  return {
    placement_id: placementId,
    start_day: { lte: to },
    end_day: { gte: from },
    OR: [
      { status: AD_BOOKING_CONFIRMED },
      { status: AD_BOOKING_AWAITING, hold_expires_at: { gt: now } },
    ],
  };
}
