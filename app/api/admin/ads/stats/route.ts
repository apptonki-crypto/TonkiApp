import { adStatsQuerySchema } from "src/lib/ads/schemas";
import { loadAdminAdStats } from "src/lib/ads/stats";
import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";

/** `?from=&to=` (opcionales): impresiones, clics y CTR de mis anuncios, por placement y por reserva. */
export async function GET(req: Request) {
  try {
    const gate = await requireActiveAdminSession();
    if (!gate.ok) return gate.response;
    const params = new URL(req.url).searchParams;
    const parsed = adStatsQuerySchema.safeParse({
      from: params.get("from") ?? undefined,
      to: params.get("to") ?? undefined,
    });
    if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "Fechas no válidas", 400);
    return apiSuccess(await loadAdminAdStats(gate.userId, parsed.data));
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/ads/stats]", err);
    if (infra) return infra;
    return apiError("No se pudieron cargar las métricas", 500);
  }
}
