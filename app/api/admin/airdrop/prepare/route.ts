import { apiError, apiSuccess } from "src/lib/api/response";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { loadAirdropEligibleUsers } from "src/lib/airdrop/loadAirdropEligibleUsers";
import { prepareAirdropTransaction } from "src/lib/airdrop/sendAirdropTransaction";

/** Arma la transacción sin firmar; la firma y el envío los hace el negocio con Pollar. */
export async function POST() {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;

    const { config, users, sourcePublicKey } = await loadAirdropEligibleUsers(
      gate.userId
    );

    if (!config || config.amount <= 0) {
      return apiError("Configura el monto del airdrop antes de enviarlo", 400);
    }
    if (!sourcePublicKey) {
      return apiError("Tu cuenta no tiene wallet de Stellar", 400);
    }

    const result = await prepareAirdropTransaction({
      sourcePublicKey,
      config,
      users,
      asset: config.asset,
    });

    if (!result.ok) return apiError(result.error, 400);

    return apiSuccess({
      unsigned_xdr: result.unsigned_xdr,
      network_passphrase: result.network_passphrase,
      source_public_key: result.source_public_key,
      total_amount: result.total_amount,
      users_involved: result.users_involved,
      fees: result.fees,
      asset: config.asset,
    });
  } catch {
    return apiError("Error al preparar el airdrop", 500);
  }
}
