import { z } from "zod";

import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { parseRequestJson } from "src/lib/api/readJsonSafely";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";
import { approveCampaignSnapshot } from "src/lib/campaigns/snapshot";

type RouteContext = { params: Promise<{ campaignId: string }> };

const approveSchema = z.object({
  entries_hash: z.string().regex(/^[a-f0-9]{64}$/, "El hash del cierre no es válido"),
});

/** El comercio dueño aprueba el cierre enviando el hash que vio. */
export async function POST(req: Request, { params }: RouteContext) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;
    const parsed = approveSchema.safeParse(await parseRequestJson(req));
    if (!parsed.success) {
      return apiError(parsed.error.issues[0]?.message ?? "Solicitud inválida", 400);
    }
    const { campaignId } = await params;
    const r = await approveCampaignSnapshot(campaignId, {
      adminId: gate.userId,
      entriesHash: parsed.data.entries_hash,
    });
    if (!r.ok) return apiError(r.error, r.status);
    return apiSuccess({ snapshot: r.snapshot });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/campaigns/[id]/snapshot/approve POST]", err);
    if (infra) return infra;
    return apiError("No se pudo aprobar el cierre del campaign", 500);
  }
}
