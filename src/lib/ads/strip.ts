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

/**
 * Anuncios elegibles para la tira: solo reservas confirmadas cuyo rango incluye hoy (CDMX),
 * de un placement activo. Sin pagar, vencidas, canceladas o fuera de fechas nunca salen.
 * El orden rota por usuario y día (`rotateAds`); `limit` recorta después de rotar, así que
 * con más anuncios que lugares cada usuario ve un subconjunto distinto.
 */
export async function loadStrip(
  placementCode: string,
  userId: string,
  limit: number,
  now: Date = new Date()
): Promise<StripResult> {
  const day = todayKey(now);
  const live = await listLiveAds(placementCode, day);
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
