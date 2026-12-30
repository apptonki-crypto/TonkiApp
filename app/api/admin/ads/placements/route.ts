import { listActivePlacements } from "src/lib/ads/queries";
import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";

/** Espacios de anuncio con su precio por día. Cualquier negocio activo, con o sin membresía. */
export async function GET() {
  try {
    const gate = await requireActiveAdminSession();
    if (!gate.ok) return gate.response;
    return apiSuccess({ placements: await listActivePlacements() });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/ads/placements]", err);
    if (infra) return infra;
    return apiError("No se pudieron cargar los espacios de anuncio", 500);
  }
}
