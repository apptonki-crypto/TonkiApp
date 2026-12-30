import { getAdminCampaign } from "src/lib/campaigns/queries";
import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";

type RouteContext = { params: Promise<{ campaignId: string }> };

export async function GET(_req: Request, { params }: RouteContext) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;
    const { campaignId } = await params;
    const campaign = await getAdminCampaign(gate.userId, campaignId, new Date());
    if (!campaign) return apiError("Ese campaign no existe.", 404);
    return apiSuccess({ campaign });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/campaigns/[id]]", err);
    if (infra) return infra;
    return apiError("No se pudo cargar el campaign", 500);
  }
}
