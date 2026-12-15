import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveClientSession } from "src/lib/api/requireActiveClient";
import { apiError, apiSuccess } from "src/lib/api/response";
import { markInboxRead } from "src/lib/coupons/inbox";

type RouteContext = { params: Promise<{ messageId: string }> };

/** Marca un mensaje de la bandeja como leído. */
export async function POST(_req: Request, { params }: RouteContext) {
  try {
    const gate = await requireActiveClientSession();
    if (!gate.ok) return gate.response;
    const { messageId } = await params;
    const found = await markInboxRead(gate.userId, messageId);
    if (!found) return apiError("Ese mensaje no existe.", 404);
    return apiSuccess({ message_id: messageId, read: true });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/inbox/[id]/read POST]", err);
    if (infra) return infra;
    return apiError("No se pudo marcar como leído", 500);
  }
}
