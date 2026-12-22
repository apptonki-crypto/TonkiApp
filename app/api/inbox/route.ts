import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveClientSession } from "src/lib/api/requireActiveClient";
import { apiError, apiSuccess } from "src/lib/api/response";
import { listInbox } from "src/lib/coupons/inbox";

/** Bandeja del cliente: sus mensajes y cupones, los más nuevos primero. */
export async function GET() {
  try {
    const gate = await requireActiveClientSession();
    if (!gate.ok) return gate.response;
    const messages = await listInbox(gate.userId);
    const res = apiSuccess({ messages });
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/inbox GET]", err);
    if (infra) return infra;
    return apiError("No se pudo cargar tu bandeja", 500);
  }
}
