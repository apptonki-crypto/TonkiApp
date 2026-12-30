import { loadAvailability } from "src/lib/ads/queries";
import { availabilityQuerySchema } from "src/lib/ads/schemas";
import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";

/** `?placement=&from=AAAA-MM-DD&to=AAAA-MM-DD`: precio y lugar por día para el calendario. */
export async function GET(req: Request) {
  try {
    const gate = await requireActiveAdminSession();
    if (!gate.ok) return gate.response;
    const params = new URL(req.url).searchParams;
    const parsed = availabilityQuerySchema.safeParse({
      placement: params.get("placement") ?? undefined,
      from: params.get("from") ?? "",
      to: params.get("to") ?? "",
    });
    if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "Fechas no válidas", 400);
    const r = await loadAvailability(parsed.data.placement, parsed.data.from, parsed.data.to, new Date());
    if (!r.ok) return apiError(r.error, r.status);
    return apiSuccess({ placement: r.placement, days: r.days });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/ads/availability]", err);
    if (infra) return infra;
    return apiError("No se pudo cargar el calendario", 500);
  }
}
