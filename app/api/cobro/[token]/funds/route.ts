import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { apiError, apiSuccess } from "src/lib/api/response";
import { getSessionUserId } from "src/lib/auth/session";
import { quoteChargeFunds } from "src/lib/charges/settlement/funds";

type RouteContext = {
  params: Promise<{ token: string }>;
};

/** Costo del cobro en cada activo contra el saldo de la wallet del cliente. */
export async function GET(_req: Request, context: RouteContext) {
  try {
    const userId = await getSessionUserId();
    if (!userId) return apiError("No autenticado", 401);
    const { token } = await context.params;
    const result = await quoteChargeFunds(token, userId);
    if (!result.ok) return apiError(result.error, result.status);
    return apiSuccess({ funds: result.funds });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/cobro/funds GET]", err);
    if (infra) return infra;
    return apiError("No se pudo leer tu saldo", 500);
  }
}
