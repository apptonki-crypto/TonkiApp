import { adEventsSchema } from "src/lib/ads/schemas";
import { recordAdEvents } from "src/lib/ads/tracking";
import { requireActiveViewerSession } from "src/lib/ads/viewer";
import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { parseRequestJson } from "src/lib/api/readJsonSafely";
import { apiError, apiSuccess } from "src/lib/api/response";

/**
 * `{ events: [{ booking_id, type: "impression" | "click" }] }` (hasta 20). Cuenta una vez por
 * usuario, anuncio, tipo y día; repetir el envío es seguro y responde 200 igual.
 */
export async function POST(req: Request) {
  try {
    const gate = await requireActiveViewerSession();
    if (!gate.ok) return gate.response;
    const parsed = adEventsSchema.safeParse(await parseRequestJson(req));
    if (!parsed.success) return apiError("Eventos no válidos", 400);
    return apiSuccess(await recordAdEvents(gate.userId, parsed.data.events));
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/ads/events]", err);
    if (infra) return infra;
    return apiError("No se pudieron registrar los eventos", 500);
  }
}
