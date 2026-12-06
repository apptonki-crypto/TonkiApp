import { NextResponse } from "next/server";

import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { parseRequestJson } from "src/lib/api/readJsonSafely";
import { requireActiveAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";
import { settleMembershipPayment } from "src/lib/membership/settle";

export async function POST(req: Request) {
  try {
    const gate = await requireActiveAdminSession();
    if (!gate.ok) return gate.response;
    const json = await parseRequestJson(req);
    const body = json && typeof json === "object" ? (json as { tx_hash?: unknown }) : {};
    const txHash = typeof body.tx_hash === "string" ? body.tx_hash : null;

    const result = await settleMembershipPayment(gate.userId, txHash);
    if (!result.ok) {
      if (result.retry) {
        return NextResponse.json(
          { success: false, retry: true, error: result.error },
          { status: 202 }
        );
      }
      return apiError(result.error, result.status);
    }
    return apiSuccess({ message: "Membresía activada.", expires_at: result.expires_at });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/membership/settle]", err);
    if (infra) return infra;
    return apiError("No se pudo confirmar el pago", 500);
  }
}
