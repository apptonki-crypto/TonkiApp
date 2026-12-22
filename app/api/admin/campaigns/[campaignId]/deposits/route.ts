import { NextResponse } from "next/server";

import { getDepositInstructions, recordCampaignDeposit } from "src/lib/campaigns/deposit";
import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { parseRequestJson } from "src/lib/api/readJsonSafely";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";

type RouteContext = { params: Promise<{ campaignId: string }> };

/** A dónde depositar (wallet de Tonki + memo del campaign) y cuánto falta. */
export async function GET(_req: Request, { params }: RouteContext) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;
    const { campaignId } = await params;
    if (!campaignId || campaignId.length > 36) return apiError("Ese campaign no existe.", 404);
    const r = await getDepositInstructions(gate.userId, campaignId);
    if (!r) return apiError("Ese campaign no existe.", 404);
    if ("error" in r) return apiError(r.error, r.status);
    return apiSuccess({ deposit: r });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/campaigns/[id]/deposits GET]", err);
    if (infra) return infra;
    return apiError("No se pudo cargar el fondeo", 500);
  }
}

/** Body `{ tx_hash }`: verifica la transferencia en Horizon y la registra como depósito. */
export async function POST(req: Request, { params }: RouteContext) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;
    const { campaignId } = await params;
    if (!campaignId || campaignId.length > 36) return apiError("Ese campaign no existe.", 404);
    const json = await parseRequestJson(req);
    const body = json && typeof json === "object" ? (json as { tx_hash?: unknown }) : {};
    const txHash = typeof body.tx_hash === "string" ? body.tx_hash : null;

    const r = await recordCampaignDeposit(gate.userId, campaignId, txHash);
    if (!r.ok) {
      if (r.retry) return NextResponse.json({ success: false, retry: true, error: r.error }, { status: 202 });
      return apiError(r.error, r.status);
    }
    const deposit = {
      recorded: r.recorded,
      amount: r.amount,
      tx_hash: r.tx_hash,
      network: r.network,
      deposited: r.deposited,
      missing: r.missing,
      status: r.status,
    };
    return apiSuccess({ deposit }, r.recorded ? 201 : 200);
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/campaigns/[id]/deposits POST]", err);
    if (infra) return infra;
    return apiError("No se pudo registrar el depósito", 500);
  }
}
