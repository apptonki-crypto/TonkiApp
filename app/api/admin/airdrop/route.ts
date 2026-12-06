import { apiError, apiSuccess } from "src/lib/api/response";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { normalizeAirdropCriteria } from "src/lib/airdrop/constants";
import { loadAirdropEligibleUsers } from "src/lib/airdrop/loadAirdropEligibleUsers";

export async function GET(request: Request) {
  try {
    const gate = await requireActiveMemberAdminSession();
    if (!gate.ok) return gate.response;

    const q = new URL(request.url).searchParams;
    const maxRaw = Number(q.get("max_users"));
    const { config, users, sourcePublicKey } = await loadAirdropEligibleUsers(gate.userId, {
      criteria: q.has("criteria") ? normalizeAirdropCriteria(q.get("criteria")) : undefined,
      max_users: Number.isInteger(maxRaw) && maxRaw > 0 && maxRaw <= 1000 ? maxRaw : undefined,
    });

    return apiSuccess({
      amount: config?.amount ?? 0,
      asset: config?.asset ?? "XLM",
      source_public_key: sourcePublicKey,
      scheduled_date: config?.scheduled_date?.toISOString() ?? null,
      scheduled_end_date: config?.scheduled_end_date?.toISOString() ?? null,
      max_users: config?.max_users ?? 0,
      periodicity_months: config?.periodicity_months ?? 0,
      criteria: config?.criteria ?? "tonkis",
      audience: "hive",
      users,
    });
  } catch {
    return apiError("Error al cargar el airdrop", 500);
  }
}
