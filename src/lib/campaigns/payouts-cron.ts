import { timingSafeEqual } from "node:crypto";

import { apiError, apiSuccess } from "src/lib/api/response";
import { defaultPayoutDeps, runCampaignPayoutJob, type PayoutDeps } from "src/lib/campaigns/payouts";

function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Job de pagos (tarjeta #6): paga los campaigns aprobados por el comercio. */
export async function handleCampaignPayoutCron(request: Request, deps?: PayoutDeps | null): Promise<Response> {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (!secret) return apiError("Cron no configurado.", 503);
  const header = request.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!provided || !secretMatches(provided, secret)) return apiError("No autorizado.", 401);

  const resolved = deps === undefined ? defaultPayoutDeps() : deps;
  if (!resolved) return apiError("La wallet de campaigns no está configurada para firmar.", 503);
  try {
    return apiSuccess(await runCampaignPayoutJob(resolved));
  } catch (error) {
    console.error("[campaigns-payouts] el job falló", error);
    return apiError("No se pudo correr el job de pagos.", 502);
  }
}
