import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";
import { reconcileCampaign } from "src/lib/campaigns/reconcile";

type RouteContext = { params: Promise<{ campaignId: string }> };

/** Concilia un campaign terminado: compara lo esperado contra lo realmente retirado. */
export async function POST(_req: Request, { params }: RouteContext) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;
    const { campaignId } = await params;
    const r = await reconcileCampaign(campaignId, { adminId: gate.userId });
    if (!r.ok) return apiError(r.error, r.status);
    return apiSuccess({ campaign_status: r.campaign_status, reconciliation: r.reconciliation });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/campaigns/[id]/reconcile POST]", err);
    if (infra) return infra;
    return apiError("No se pudo conciliar el campaign", 500);
  }
}
