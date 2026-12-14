import { STELLAR_ACCOUNT_PATTERN } from "src/lib/charges/settlement/config";

/** Tira patrocinada del feed. La fila la crea la migración `backend2_ad_placement_seed`. */
export const AD_STRIP_PLACEMENT_CODE = "feed_sponsored_strip";

/** awaiting_payment | confirmed | expired | cancelled */
export const AD_BOOKING_AWAITING = "awaiting_payment";
export const AD_BOOKING_CONFIRMED = "confirmed";
export const AD_BOOKING_EXPIRED = "expired";
export const AD_BOOKING_CANCELLED = "cancelled";

export const AD_TARGET_ESTABLISHMENT = "establishment";
export const AD_TARGET_POST = "post";

/** Tiempo que se aparta una reserva sin pagar. */
export const AD_HOLD_MINUTES = 30;
export const AD_MIN_DAYS = 1;
export const AD_MAX_DAYS = 30;
/** Hasta cuántos días adelante puede empezar una reserva. */
export const AD_MAX_START_AHEAD_DAYS = 90;

/** impression | click (AdEvent.type). */
export const AD_EVENT_IMPRESSION = "impression";
export const AD_EVENT_CLICK = "click";
export const AD_EVENT_TYPES = [AD_EVENT_IMPRESSION, AD_EVENT_CLICK] as const;
export type AdEventType = (typeof AD_EVENT_TYPES)[number];

/** Cuántos anuncios devuelve la tira por petición (por defecto y como máximo). */
export const AD_STRIP_DEFAULT_LIMIT = 10;
export const AD_STRIP_MAX_LIMIT = 20;
/** Eventos por petición de tracking: la tira manda sus impresiones en lote. */
export const AD_EVENTS_MAX_BATCH = 20;

export const ADS_UNAVAILABLE = "Los anuncios no están disponibles por ahora.";

/**
 * Wallet de Tonki que cobra los anuncios: `ADS_WALLET_ADDRESS` o, si falta, la de la membresía.
 * Nunca es la del negocio: el anuncio se le paga a Tonki.
 */
export function readAdsWallet(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const raw of [env.ADS_WALLET_ADDRESS, env.MEMBERSHIP_WALLET_ADDRESS]) {
    const value = raw?.trim();
    if (value && STELLAR_ACCOUNT_PATTERN.test(value)) return value;
  }
  return null;
}
