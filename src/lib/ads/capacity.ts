import type { Prisma } from "src/generated/prisma/client";
import { countPerDay, occupyingWhere } from "src/lib/ads/occupancy";

/** Algún día del rango ya llegó a `capacity_per_day`. */
export class SlotFullError extends Error {
  constructor() {
    super("Ya no hay lugar en esas fechas.");
    this.name = "SlotFullError";
  }
}

/**
 * Dentro de una transacción: bloquea la fila del placement y revisa que cada día de
 * [from, to] tenga lugar. El `FOR UPDATE` forma en fila a las compras del mismo placement,
 * así que contar y luego insertar no puede sobrevender. Sin capacidad no bloquea nada.
 * `excludeBookingId` deja fuera la propia reserva (pago tardío de una reserva vencida).
 */
export async function assertCapacity(
  tx: Prisma.TransactionClient,
  args: {
    placementId: string;
    capacity: number | null;
    from: string;
    to: string;
    now: Date;
    excludeBookingId?: string;
  }
): Promise<void> {
  const { placementId, capacity, from, to, now, excludeBookingId } = args;
  if (capacity === null) return;
  await tx.$queryRaw`SELECT placement_id FROM AdPlacement WHERE placement_id = ${placementId} FOR UPDATE`;
  const taken = await tx.adBooking.findMany({
    where: {
      ...occupyingWhere(placementId, from, to, now),
      ...(excludeBookingId ? { NOT: { booking_id: excludeBookingId } } : {}),
    },
    select: { start_day: true, end_day: true },
  });
  for (const booked of countPerDay(taken, from, to).values()) {
    if (booked >= capacity) throw new SlotFullError();
  }
}
