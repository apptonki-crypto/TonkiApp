import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";
import { readRequestedPayAsset } from "src/lib/charges/settlement/schemas";
import { lockMembershipIntent } from "src/lib/membership/intent";

/** Body opcional `{ asset }`: código de `PAYMENT_ASSETS`. */
export async function POST(req: Request) {
  try {
    const gate = await requireActiveAdminSession();
    if (!gate.ok) return gate.response;
    const requested = await readRequestedPayAsset(req);
    if (!requested.ok) return apiError("Solicitud inválida", 400);
    const result = await lockMembershipIntent(gate.userId, {}, requested.asset);
    if (!result.ok) return apiError(result.error, result.status);
    return apiSuccess({ intent: result.intent });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/membership/intent]", err);
    if (infra) return infra;
    return apiError("No se pudo preparar el pago", 500);
  }
}
