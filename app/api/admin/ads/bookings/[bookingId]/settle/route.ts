import { NextResponse } from "next/server";

import { settleAdBooking } from "src/lib/ads/settle";
import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { parseRequestJson } from "src/lib/api/readJsonSafely";
import { requireActiveAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";

type RouteContext = { params: Promise<{ bookingId: string }> };

/** Body `{ tx_hash }`: verifica el pago en Horizon y confirma la reserva. */
export async function POST(req: Request, context: RouteContext) {
  try {
    const gate = await requireActiveAdminSession();
    if (!gate.ok) return gate.response;
    const { bookingId } = await context.params;
    if (!bookingId || bookingId.length > 36) return apiError("Reserva no válida", 404);
    const json = await parseRequestJson(req);
    const body = json && typeof json === "object" ? (json as { tx_hash?: unknown }) : {};
    const txHash = typeof body.tx_hash === "string" ? body.tx_hash : null;

    const r = await settleAdBooking(gate.userId, bookingId, txHash);
    if (!r.ok) {
      if (r.retry) {
        return NextResponse.json({ success: false, retry: true, error: r.error }, { status: 202 });
      }
      return apiError(r.error, r.status);
    }
    return apiSuccess({
      message: "Anuncio confirmado.",
      booking_id: r.booking_id,
      start_day: r.start_day,
      end_day: r.end_day,
    });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/ads/bookings settle]", err);
    if (infra) return infra;
    return apiError("No se pudo confirmar el pago", 500);
  }
}
