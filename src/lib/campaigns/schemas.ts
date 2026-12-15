import { z } from "zod";

import { AD_TARGET_ESTABLISHMENT, AD_TARGET_POST } from "src/lib/ads/config";
import { isDayKey } from "src/lib/ads/days";
import { CAMPAIGN_CRITERIA, CAMPAIGN_MAX_WINNERS } from "src/lib/campaigns/config";
import { STELLAR_ACCOUNT_PATTERN } from "src/lib/charges/settlement/config";

const dayKey = (label: string) =>
  z.string().trim().refine(isDayKey, `${label} no válida (usa AAAA-MM-DD)`);

/** Monto con hasta 7 decimales (Decimal(20,7)), como texto para no perder precisión. */
const amount = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,13}(\.\d{1,7})?$/.test(v), "Monto no válido (hasta 7 decimales)");

/** Anuncio opcional comprado junto con el campaign. Su cuota se paga aparte del presupuesto. */
const campaignAdSchema = z
  .object({
    start_day: dayKey("Fecha de inicio del anuncio").optional(),
    end_day: dayKey("Fecha de fin del anuncio").optional(),
    title: z.string().trim().min(1).max(150),
    image_url: z.string().trim().url().max(2048).nullish().transform((v) => v ?? null),
    target_type: z.enum([AD_TARGET_ESTABLISHMENT, AD_TARGET_POST]).default(AD_TARGET_ESTABLISHMENT),
    target_post_id: z.string().trim().min(1).max(36).optional(),
  })
  .refine((a) => a.target_type !== AD_TARGET_POST || !!a.target_post_id, {
    message: "Falta la oferta del anuncio",
  });

export const createCampaignSchema = z.object({
  name: z.string().trim().min(1).max(150),
  /** Tienda: local de la franquicia. Si falta, el primero del negocio. */
  establishment_id: z.string().trim().min(1).max(36).optional(),
  budget_amount: amount,
  /** Opcionales: si vienen, tienen que ser los que acepta Tonki. */
  asset_code: z.string().trim().min(1).max(12).optional(),
  asset_issuer: z.string().trim().regex(STELLAR_ACCOUNT_PATTERN, "Emisor no válido").optional(),
  start_day: dayKey("Fecha de inicio"),
  end_day: dayKey("Fecha de fin"),
  criteria: z.enum(CAMPAIGN_CRITERIA).default("visits"),
  max_winners: z.coerce.number().int().min(1).max(CAMPAIGN_MAX_WINNERS),
  min_qualified_visits: z.coerce.number().int().min(1).default(1),
  /** A dónde va el rendimiento neto. Si falta, la wallet del negocio. */
  merchant_wallet: z.string().trim().regex(STELLAR_ACCOUNT_PATTERN, "Wallet no válida").optional(),
  /** El sufijo "-ad" del anuncio cabe en los 64 del anuncio. */
  idempotency_key: z.string().trim().regex(/^[A-Za-z0-9_-]{8,60}$/, "Llave de idempotencia no válida"),
  ad: campaignAdSchema.optional(),
});

export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;
