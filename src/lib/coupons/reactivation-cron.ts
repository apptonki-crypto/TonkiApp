import { timingSafeEqual } from "node:crypto";

import { apiError, apiSuccess } from "src/lib/api/response";

import { runReactivationJob } from "./reactivation-job";

function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Punto de entrada del scheduler para el job diario de reactivación. Solo responde a
 * `CRON_SECRET`; si falta, el endpoint queda cerrado. Llamarlo varias veces el mismo día
 * es seguro: el job es idempotente.
 */
export async function handleReactivationCron(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (!secret) return apiError("Cron no configurado.", 503);

  const header = request.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!provided || !secretMatches(provided, secret)) return apiError("No autorizado.", 401);

  try {
    const run = await runReactivationJob();
    return apiSuccess({ run_day: run.run_day, already_done: run.already_done, ...run.stats });
  } catch (error) {
    console.error("[reactivation] el job falló", error);
    return apiError("No se pudo correr el job de reactivación.", 500);
  }
}
