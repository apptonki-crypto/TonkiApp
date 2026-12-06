import { NextResponse } from "next/server";

import { apiError, apiSuccess } from "src/lib/api/response";
import { parseRequestJson } from "src/lib/api/readJsonSafely";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { loadAirdropEligibleUsers } from "src/lib/airdrop/loadAirdropEligibleUsers";
import { airdropConfirmBodySchema } from "src/lib/airdrop/schemas";
import { confirmAirdropTransaction } from "src/lib/airdrop/sendAirdropTransaction";

/**
 * Registra un airdrop que el negocio ya firmó y envió con Pollar. Recibe solo el hash y lo
 * verifica en Horizon; 202 `{ retry: true }` si la red todavía no lo indexa.
 */
export async function POST(req: Request) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;

    const raw = await parseRequestJson(req);
    if (raw === null) return apiError("Cuerpo JSON inválido", 400);

    const parsed = airdropConfirmBodySchema.safeParse(raw);
    if (!parsed.success) {
      return apiError(parsed.error.issues[0]?.message ?? "Datos inválidos", 400);
    }

    const { config, users, sourcePublicKey } = await loadAirdropEligibleUsers(
      gate.userId
    );
    if (!config || config.amount <= 0) {
      return apiError("Configura el monto del airdrop antes de enviarlo", 400);
    }
    if (!sourcePublicKey) {
      return apiError("Tu cuenta no tiene wallet de Stellar", 400);
    }

    const result = await confirmAirdropTransaction({
      txHash: parsed.data.tx_hash,
      sourcePublicKey,
      config,
      users,
      asset: config.asset,
    });

    if (!result.ok) {
      if ("retry" in result) {
        return NextResponse.json({ success: true, retry: true }, { status: 202 });
      }
      return apiError(result.error, 502);
    }

    return apiSuccess({
      message: "Airdrop enviado con éxito",
      log_id: result.log_id,
      transaction_hash: result.transaction_hash,
      horizon_url: result.horizon_url,
      source_public_key: result.source_public_key,
      total_amount: result.total_amount,
      users_involved: result.users_involved,
      fees: result.fees,
      asset: config.asset,
    });
  } catch {
    return apiError("Error al registrar el airdrop", 500);
  }
}
