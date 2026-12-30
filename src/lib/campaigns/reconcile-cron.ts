import { timingSafeEqual } from "node:crypto";

import { apiError, apiSuccess } from "src/lib/api/response";
import { listCampaignsToReconcile, reconcileCampaign } from "src/lib/campaigns/reconcile";

function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Punto de entrada del scheduler para conciliar campaigns terminados. Solo responde a
 * `CRON_SECRET`; si falta, el endpoint queda cerrado. Concilia en serie y un fallo no
 * detiene al resto.
 */
export async function handleReconcileCron(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (!secret) return apiError("Cron no configurado.", 503);

  const header = request.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!provided || !secretMatches(provided, secret)) return apiError("No autorizado.", 401);

  let ids: string[];
  try {
    ids = await listCampaignsToReconcile();
  } catch (error) {
    console.error("[campaigns-reconcile] no se pudo listar", error);
    return apiError("No se pudieron listar los campaigns a conciliar.", 500);
  }

  let reconciled = 0;
  let blocked = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      const r = await reconcileCampaign(id);
      if (!r.ok) failed += 1;
      else if (r.reconciliation.status === "ok") reconciled += 1;
      else blocked += 1;
    } catch (error) {
      failed += 1;
      console.error(`[campaigns-reconcile] falló ${id}`, error);
    }
  }
  return apiSuccess({ checked: ids.length, reconciled, blocked, failed });
}
