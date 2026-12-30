import { createAdBooking } from "src/lib/ads/booking";
import { listAdminBookings } from "src/lib/ads/queries";
import { createAdBookingSchema } from "src/lib/ads/schemas";
import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { parseRequestJson } from "src/lib/api/readJsonSafely";
import { requireActiveAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";

/** Mis reservas de anuncios con su estado real. */
export async function GET() {
  try {
    const gate = await requireActiveAdminSession();
    if (!gate.ok) return gate.response;
    return apiSuccess({ bookings: await listAdminBookings(gate.userId, new Date()) });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/ads/bookings GET]", err);
    if (infra) return infra;
    return apiError("No se pudieron cargar tus anuncios", 500);
  }
}

/**
 * Reserva un anuncio y devuelve el pago a firmar. No exige membresía.
 * 201 si se creó; 200 si la `idempotency_key` ya existía (misma reserva, sin cobrar de nuevo).
 */
export async function POST(req: Request) {
  try {
    const gate = await requireActiveAdminSession();
    if (!gate.ok) return gate.response;
    const parsed = createAdBookingSchema.safeParse(await parseRequestJson(req));
    if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "Solicitud inválida", 400);
    const r = await createAdBooking(gate.userId, parsed.data);
    if (!r.ok) return apiError(r.error, r.status);
    return apiSuccess({ booking: r.booking, intent: r.intent }, r.created ? 201 : 200);
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/ads/bookings POST]", err);
    if (infra) return infra;
    return apiError("No se pudo reservar el anuncio", 500);
  }
}
