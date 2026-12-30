import { z } from "zod";

import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { parseRequestJson } from "src/lib/api/readJsonSafely";
import { requireActiveClientSession } from "src/lib/api/requireActiveClient";
import { apiError, apiSuccess } from "src/lib/api/response";
import { setPromoOptIn } from "src/lib/coupons/optin";

const bodySchema = z.object({ establishment_id: z.uuid(), opted_in: z.boolean() });

/** El cliente activa o desactiva las promociones de un local. */
export async function POST(req: Request) {
  try {
    const gate = await requireActiveClientSession();
    if (!gate.ok) return gate.response;
    const parsed = bodySchema.safeParse(await parseRequestJson(req));
    if (!parsed.success) return apiError("Datos inválidos", 400);
    const r = await setPromoOptIn(gate.userId, parsed.data.establishment_id, parsed.data.opted_in);
    if (!r.ok) return apiError(r.error, r.status);
    return apiSuccess({ opt_in: r.opt_in });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/promos/opt-in POST]", err);
    if (infra) return infra;
    return apiError("No se pudo guardar tu preferencia", 500);
  }
}
