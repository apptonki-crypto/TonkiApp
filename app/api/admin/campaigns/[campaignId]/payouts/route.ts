import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";
import { listCampaignPayouts } from "src/lib/campaigns/payouts";

type RouteContext = { params: Promise<{ campaignId: string }> };

/** Pagos del campaign con su hash y enlace al explorer (recibos). Solo el comercio dueño. */
export async function GET(_req: Request, { params }: RouteContext) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;
    const { campaignId } = await params;
    const r = await listCampaignPayouts(campaignId, gate.userId);
    if (!r) return apiError("Ese campaign no existe.", 404);
    return apiSuccess(r);
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/campaigns/[id]/payouts GET]", err);
    if (infra) return infra;
    return apiError("No se pudieron leer los pagos del campaign", 500);
  }
}
