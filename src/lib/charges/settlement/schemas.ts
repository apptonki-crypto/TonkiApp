import { z } from "zod";

import { parseRequestJson } from "src/lib/api/readJsonSafely";

/** Cuerpo opcional de `/intent`: el código del activo con el que se quiere pagar. */
export const payIntentRequestSchema = z.object({
  asset: z.string().trim().regex(/^[A-Za-z0-9]{1,12}$/).optional(),
});

/**
 * Lee el activo pedido en `/intent`. Un cuerpo vacío es válido (activo predeterminado
 * o el ya bloqueado); un cuerpo con forma inválida devuelve `ok: false`.
 */
export async function readRequestedPayAsset(
  req: Request
): Promise<{ ok: true; asset: string | null } | { ok: false }> {
  const body = await parseRequestJson(req);
  if (body === null) return { ok: true, asset: null };
  const parsed = payIntentRequestSchema.safeParse(body);
  if (!parsed.success) return { ok: false };
  return { ok: true, asset: parsed.data.asset ?? null };
}
