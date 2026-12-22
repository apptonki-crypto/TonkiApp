import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";
import { freezeCampaignSnapshot, getCampaignSnapshot } from "src/lib/campaigns/snapshot";

type RouteContext = { params: Promise<{ campaignId: string }> };

/** Consulta el cierre congelado del campaign (elegibles, montos y hash). */
export async function GET(_req: Request, { params }: RouteContext) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;
    const { campaignId } = await params;
    const r = await getCampaignSnapshot(campaignId, gate.userId);
    if (!r.ok) return apiError(r.error, r.status);
    return apiSuccess({ snapshot: r.snapshot });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/campaigns/[id]/snapshot GET]", err);
    if (infra) return infra;
    return apiError("No se pudo consultar el cierre del campaign", 500);
  }
}

/** Congela el cierre: 201 si se creó, 200 si ya existía (idempotente). */
export async function POST(_req: Request, { params }: RouteContext) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;
    const { campaignId } = await params;
    const r = await freezeCampaignSnapshot(campaignId, { adminId: gate.userId });
    if (!r.ok) return apiError(r.error, r.status);
    return apiSuccess({ snapshot: r.snapshot }, r.created ? 201 : 200);
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/campaigns/[id]/snapshot POST]", err);
    if (infra) return infra;
    return apiError("No se pudo congelar el cierre del campaign", 500);
  }
}
