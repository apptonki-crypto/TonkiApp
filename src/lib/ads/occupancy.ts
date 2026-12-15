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

/**
 * Cuántas reservas caen en cada día de [from, to]. Arreglo de diferencias: O(reservas + días)
 * en vez de recorrer todos los días por cada reserva.
 */
export function countPerDay(bookings: Span[], from: string, to: string): Map<string, number> {
  const days = listDays(from, to);
  // Día → posición. Los días son AAAA-MM-DD: se comparan como texto y se ubican sin crear Date.
  const index = new Map(days.map((d, i) => [d, i]));
  const delta = new Array<number>(days.length + 1).fill(0);
  for (const b of bookings) {
    if (b.end_day < from || b.start_day > to) continue;
    const first = b.start_day <= from ? 0 : (index.get(b.start_day) as number);
    const last = b.end_day >= to ? days.length - 1 : (index.get(b.end_day) as number);
    delta[first] += 1;
    delta[last + 1] -= 1;
  }
  const counts = new Map<string, number>();
  let running = 0;
  days.forEach((day, i) => {
    running += delta[i];
    counts.set(day, running);
  });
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
