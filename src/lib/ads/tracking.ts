import { createHash } from "node:crypto";

import {
  AD_BOOKING_CONFIRMED,
  AD_EVENT_CLICK,
  AD_EVENT_IMPRESSION,
  AD_STRIP_MAX_LIMIT,
  type AdEventType,
} from "src/lib/ads/config";
import { todayKey } from "src/lib/ads/days";
import { rotateAds } from "src/lib/ads/rotation";
import prisma from "src/lib/db";

export type AdEventInput = { booking_id: string; type: AdEventType };

export type TrackResult = {
  /** Eventos nuevos guardados (incluye la impresión implícita de un clic). */
  recorded: number;
  /** Ya contados hoy para este usuario, o repetidos en el mismo lote. */
  duplicates: number;
  /** No cuenta: anuncio no vigente hoy, fuera de la tira de este usuario o del propio negocio. */
  ignored: number;
};

/**
 * Llave de deduplicación: sha256(reserva | tipo | usuario | día), 64 hex = `AdEvent.dedupe_key`.
 * Un usuario cuenta una impresión y un clic por anuncio y día, por más veces que lo vea.
 */
export function adEventDedupeKey(bookingId: string, type: AdEventType, userId: string, day: string): string {
  return createHash("sha256").update(`${bookingId}|${type}|${userId}|${day}`).digest("hex");
}

/**
 * Registra impresiones y clics de la tira. El servidor decide el día (CDMX) y el placement a
 * partir de la reserva: el cliente solo dice qué anuncio y qué pasó.
 *
 * Reglas:
 * - Solo cuenta un anuncio que este usuario puede ver hoy: confirmado, vigente y dentro de su
 *   tira rotada (los primeros `AD_STRIP_MAX_LIMIT`). Mandar ids de otros anuncios no infla nada.
 * - Un clic implica una impresión: el CTR nunca pasa de 1.
 * - El negocio dueño y sus meseros no cuentan.
 *
 * Dedup: índice único de `dedupe_key` con `createMany({ skipDuplicates })` (`INSERT IGNORE` en
 * MySQL). Dos peticiones iguales a la vez guardan una fila, sin leer antes ni bloquear.
 * `INSERT IGNORE` también silencia un FK roto (reserva o usuario borrados entre la lectura y el
 * insert); esa fila cuenta como duplicada, lo cual es aceptable para métricas.
 * Corte de día: una tira cargada a las 23:59 cuyo evento llega a las 00:00 cuenta el día nuevo.
 */
export async function recordAdEvents(
  userId: string,
  events: AdEventInput[],
  now: Date = new Date()
): Promise<TrackResult> {
  const day = todayKey(now);

  const requested = new Map<string, AdEventInput>();
  for (const e of events) requested.set(`${e.booking_id}|${e.type}`, e);
  const repeatedInBatch = events.length - requested.size;

  const wanted = new Map(requested);
  for (const e of requested.values()) {
    if (e.type === AD_EVENT_CLICK) {
      wanted.set(`${e.booking_id}|${AD_EVENT_IMPRESSION}`, { booking_id: e.booking_id, type: AD_EVENT_IMPRESSION });
    }
  }
  const bookingIds = [...new Set(events.map((e) => e.booking_id))];

  const [live, staff] = await Promise.all([
    // Todo lo vivo hoy en los placements de esos anuncios: lo mismo que lee la tira.
    prisma.adBooking.findMany({
      where: {
        status: AD_BOOKING_CONFIRMED,
        start_day: { lte: day },
        end_day: { gte: day },
        placement: { active: true, bookings: { some: { booking_id: { in: bookingIds } } } },
      },
      select: { booking_id: true, placement_id: true, establishment_id: true, admin_id: true },
    }),
    prisma.staffMember.findUnique({ where: { user_id: userId }, select: { admin_id: true, status: true } }),
  ]);
  const ownAdmin = staff?.status === "active" ? staff.admin_id : userId;

  // Reconstruye la tira de este usuario por placement (la rotación es determinista).
  const byPlacement = new Map<string, typeof live>();
  for (const b of live) {
    const list = byPlacement.get(b.placement_id);
    if (list) list.push(b);
    else byPlacement.set(b.placement_id, [b]);
  }
  const visible = new Map<string, (typeof live)[number]>();
  for (const ads of byPlacement.values()) {
    for (const b of rotateAds(ads, userId, day).slice(0, AD_STRIP_MAX_LIMIT)) visible.set(b.booking_id, b);
  }

  const rows = [...wanted.values()].flatMap((e) => {
    const b = visible.get(e.booking_id);
    if (!b || b.admin_id === userId || b.admin_id === ownAdmin) return [];
    return [
      {
        booking_id: b.booking_id,
        placement_id: b.placement_id,
        establishment_id: b.establishment_id,
        type: e.type,
        user_id: userId,
        day,
        dedupe_key: adEventDedupeKey(b.booking_id, e.type, userId, day),
      },
    ];
  });

  const counted = rows.filter((r) => requested.has(`${r.booking_id}|${r.type}`)).length;
  const ignored = requested.size - counted;
  if (rows.length === 0) return { recorded: 0, duplicates: repeatedInBatch, ignored };

  const { count } = await prisma.adEvent.createMany({ data: rows, skipDuplicates: true });
  return { recorded: count, duplicates: repeatedInBatch + Math.max(0, counted - count), ignored };
}
