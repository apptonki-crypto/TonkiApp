import { timingSafeEqual } from "node:crypto";

import { apiError, apiSuccess } from "src/lib/api/response";
import { defaultBlendDeps, runCampaignBlendJob, type BlendDeps } from "src/lib/campaigns/blend";

function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Job de Blend (tarjetas #4 y #5): termina lo pendiente, hace supply de los campaigns activos y
 * withdraw + conciliación de los terminados. Conviene correrlo antes que el de conciliación.
 */
export async function handleCampaignBlendCron(request: Request, deps?: BlendDeps | null): Promise<Response> {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (!secret) return apiError("Cron no configurado.", 503);
  const header = request.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!provided || !secretMatches(provided, secret)) return apiError("No autorizado.", 401);

  const resolved = deps === undefined ? defaultBlendDeps() : deps;
  if (!resolved) return apiError("La wallet de campaigns no está configurada para firmar.", 503);
  try {
    return apiSuccess(await runCampaignBlendJob(resolved));
  } catch (error) {
    console.error("[campaigns-blend] el job falló", error);
    return apiError("No se pudo correr el job de Blend.", 502);
  }
}
