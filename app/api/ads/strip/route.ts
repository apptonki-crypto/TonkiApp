import { stripQuerySchema } from "src/lib/ads/schemas";
import { loadStrip } from "src/lib/ads/strip";
import { requireActiveViewerSession } from "src/lib/ads/viewer";
import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { apiError, apiSuccess } from "src/lib/api/response";

/**
 * `?placement=feed_sponsored_strip&limit=10`: anuncios elegibles de hoy para la tira, ya rotados
 * para este usuario. No registra impresiones: la app las manda a `/api/ads/events` cuando se ven.
 */
export async function GET(req: Request) {
  try {
    const gate = await requireActiveViewerSession();
    if (!gate.ok) return gate.response;
    const params = new URL(req.url).searchParams;
    const parsed = stripQuerySchema.safeParse({
      placement: params.get("placement") ?? undefined,
      limit: params.get("limit") ?? undefined,
    });
    if (!parsed.success) return apiError("Parámetros inválidos", 400);
    const strip = await loadStrip(parsed.data.placement, gate.userId, parsed.data.limit);
    const res = apiSuccess(strip);
    // Rotación por usuario: ningún caché compartido debe guardar esta respuesta.
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/ads/strip]", err);
    if (infra) return infra;
    return apiError("No se pudieron cargar los anuncios", 500);
  }
}
