import { createHash } from "node:crypto";

/**
 * Orden de la tira para un usuario en un día: cada anuncio recibe un puntaje
 * sha256(usuario | día | reserva) y se ordena por él.
 *
 * - Justo: el puntaje es uniforme, así que entre todos los usuarios cada anuncio confirmado
 *   ocupa el primer lugar con la misma probabilidad, sin importar quién pagó antes.
 * - Estable: el mismo usuario ve el mismo orden todo el día (la tira no brinca al recargar).
 * - Sin estado: no guarda contadores ni toca la base; cualquier servidor da el mismo orden.
 */
export function rotationScore(seed: string, bookingId: string): string {
  return createHash("sha256").update(`${seed}|${bookingId}`).digest("hex");
}

export function rotateAds<T extends { booking_id: string }>(ads: T[], userId: string, day: string): T[] {
  const seed = `${userId}|${day}`;
  return ads
    .map((ad) => ({ ad, score: rotationScore(seed, ad.booking_id) }))
    .sort((a, b) => (a.score < b.score ? -1 : a.score > b.score ? 1 : 0))
    .map(({ ad }) => ad);
}
