import { createCampaign } from "src/lib/campaigns/create";
import { listAdminCampaigns } from "src/lib/campaigns/queries";
import { createCampaignSchema } from "src/lib/campaigns/schemas";
import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { parseRequestJson } from "src/lib/api/readJsonSafely";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";

/** Mis campaigns con su fondeo (recompensas y cuotas de anuncio por separado). */
export async function GET() {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;
    return apiSuccess({ campaigns: await listAdminCampaigns(gate.userId, new Date()) });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/campaigns GET]", err);
    if (infra) return infra;
    return apiError("No se pudieron cargar tus campaigns", 500);
  }
}

/**
 * Crea un campaign (y, si viene `ad`, su anuncio con pago aparte). Es una herramienta de lealtad
 * como el airdrop, así que exige membresía. 201 si se creó; 200 si la llave ya existía.
 */
export async function POST(req: Request) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;
    const parsed = createCampaignSchema.safeParse(await parseRequestJson(req));
    if (!parsed.success) return apiError(parsed.error.issues[0]?.message ?? "Datos no válidos", 400);
    const r = await createCampaign(gate.userId, parsed.data);
    if (!r.ok) return apiError(r.error, r.status);
    return apiSuccess({ campaign: r.campaign, ad: r.ad }, r.created ? 201 : 200);
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/campaigns POST]", err);
    if (infra) return infra;
    return apiError("No se pudo crear el campaign", 500);
  }
}
