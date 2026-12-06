import { apiError, apiSuccess } from "src/lib/api/response";
import { requireActiveAdminSession } from "src/lib/api/requireActiveAdmin";
import { loadAirdropEligibleUsers } from "src/lib/airdrop/loadAirdropEligibleUsers";

export async function GET() {
  try {
    const gate = await requireActiveAdminSession();
    if (!gate.ok) return gate.response;

    const { config, users, sourcePublicKey } = await loadAirdropEligibleUsers(gate.userId);

    return apiSuccess({
      amount: config?.amount ?? 0,
      asset: config?.asset ?? "TONKI",
      source_public_key: sourcePublicKey,
      scheduled_date: config?.scheduled_date?.toISOString() ?? null,
      scheduled_end_date: config?.scheduled_end_date?.toISOString() ?? null,
      max_users: config?.max_users ?? 0,
      periodicity_months: config?.periodicity_months ?? 0,
      criteria: config?.criteria ?? "tonkis",
      audience: config?.audience ?? "all",
      users,
    });
  } catch {
    return apiError("Error al cargar el airdrop", 500);
  }
}
