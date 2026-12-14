import { z } from "zod";

import { AD_STRIP_PLACEMENT_CODE, AD_TARGET_ESTABLISHMENT, AD_TARGET_POST } from "src/lib/ads/config";
import { isDayKey } from "src/lib/ads/days";

const dayKey = (label: string) =>
  z.string().trim().refine(isDayKey, `${label} no válida (usa AAAA-MM-DD)`);

const uuid = z.string().trim().min(1).max(36);

export const createAdBookingSchema = z
  .object({
    placement_code: z.string().trim().min(1).max(40).default(AD_STRIP_PLACEMENT_CODE),
    /** Local de la franquicia. Si falta, el primero del negocio. */
    establishment_id: uuid.optional(),
    start_day: dayKey("Fecha de inicio"),
    end_day: dayKey("Fecha de fin"),
    target_type: z.enum([AD_TARGET_ESTABLISHMENT, AD_TARGET_POST]).default(AD_TARGET_ESTABLISHMENT),
    target_post_id: uuid.optional(),
    title: z.string().trim().min(1, "Título requerido").max(150, "Título demasiado largo"),
    image_url: z
      .string()
      .trim()
      .max(2048, "URL de imagen demasiado larga")
      .optional()
      .transform((v) => (v ? v : null)),
    /** La genera el cliente una vez por intento de compra; repetirla devuelve la misma reserva. */
    idempotency_key: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{8,64}$/, "Llave de idempotencia no válida"),
  })
  .refine((v) => v.target_type !== AD_TARGET_POST || Boolean(v.target_post_id), {
    message: "Elige la oferta que abre el anuncio",
    path: ["target_post_id"],
  });

export type CreateAdBookingInput = z.infer<typeof createAdBookingSchema>;

export const availabilityQuerySchema = z.object({
  placement: z.string().trim().min(1).max(40).default(AD_STRIP_PLACEMENT_CODE),
  from: dayKey("Fecha inicial"),
  to: dayKey("Fecha final"),
});
