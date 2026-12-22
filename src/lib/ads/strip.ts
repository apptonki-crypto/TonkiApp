import { AD_TARGET_ESTABLISHMENT, AD_TARGET_POST } from "src/lib/ads/config";
import { todayKey } from "src/lib/ads/days";
import { listLiveAds } from "src/lib/ads/queries";
import { rotateAds } from "src/lib/ads/rotation";

export type StripAd = {
  booking_id: string;
  title: string;
  image_url: string | null;
  establishment: { establishment_id: string; name: string; avatar_url: string | null };
  /** A dónde lleva el clic: el local o una oferta (post) del mismo negocio. */
  target: { type: "establishment" } | { type: "post"; post_id: string };
};

export type StripResult = { placement: string; day: string; total: number; ads: StripAd[] };

type LiveAds = Awaited<ReturnType<typeof listLiveAds>>;

/**
 * Caché corta de los anuncios vivos por placement y día. La tira se pide en cada carga del feed
 * de cada usuario, pero la lista de anuncios vivos es la misma para todos y cambia poco
 * (al confirmar o cancelar una reserva). Con 30 s, N cargas del feed hacen una consulta en vez
 * de N. Guarda la promesa: peticiones simultáneas con la caché vacía comparten una sola lectura.
 * Costo: un anuncio recién confirmado o cancelado tarda hasta 30 s en aparecer o salir de la tira.
 * Es por proceso; el día va en la llave, así que a medianoche se lee de nuevo.
 */
export const LIVE_ADS_CACHE_MS = 30_000;
const LIVE_ADS_CACHE_MAX = 200;
const liveAdsCache = new Map<string, { at: number; ads: Promise<LiveAds> }>();

function cachedLiveAds(placementCode: string, day: string, nowMs: number): Promise<LiveAds> {
  const key = `${placementCode}|${day}`;
  const hit = liveAdsCache.get(key);
  if (hit && nowMs - hit.at < LIVE_ADS_CACHE_MS) return hit.ads;
  if (liveAdsCache.size >= LIVE_ADS_CACHE_MAX) liveAdsCache.clear();
  const ads = listLiveAds(placementCode, day);
  liveAdsCache.set(key, { at: nowMs, ads });
  // Un error no se queda en caché: la siguiente petición vuelve a intentar.
  ads.catch(() => {
    if (liveAdsCache.get(key)?.ads === ads) liveAdsCache.delete(key);
  });
  return ads;
}

/** Para pruebas. */
export function clearLiveAdsCache(): void {
  liveAdsCache.clear();
}

/**
 * Anuncios elegibles para la tira: solo reservas confirmadas cuyo rango incluye hoy (CDMX),
 * de un placement activo. Sin pagar, vencidas, canceladas o fuera de fechas nunca salen.
 * El orden rota por usuario y día (`rotateAds`); `limit` recorta después de rotar, así que
 * con más anuncios que lugares cada usuario ve un subconjunto distinto. La lista de anuncios
 * vivos sale de una caché de 30 s (`LIVE_ADS_CACHE_MS`).
 */
export async function loadStrip(
  placementCode: string,
  userId: string,
  limit: number,
  now: Date = new Date()
): Promise<StripResult> {
  const day = todayKey(now);
  const live = await cachedLiveAds(placementCode, day, now.getTime());
  const ads = rotateAds(live, userId, day)
    .slice(0, limit)
    .map(
      (ad): StripAd => ({
        booking_id: ad.booking_id,
        title: ad.title,
        image_url: ad.image_url ?? ad.establishment.avatar_url,
        establishment: {
          establishment_id: ad.establishment_id,
          name: ad.establishment.name,
          avatar_url: ad.establishment.avatar_url,
        },
        // Si la oferta se borró (target_post_id queda NULL), el anuncio lleva al local.
        target:
          ad.target_type === AD_TARGET_POST && ad.target_post_id
            ? { type: AD_TARGET_POST, post_id: ad.target_post_id }
            : { type: AD_TARGET_ESTABLISHMENT },
      })
    );
  return { placement: placementCode, day, total: live.length, ads };
}
