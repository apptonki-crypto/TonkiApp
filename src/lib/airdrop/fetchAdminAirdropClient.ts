import { fetchSessionJson } from "src/lib/api/fetchSessionJson";
import {
  normalizeAirdropAssetCode,
  normalizeAirdropAudience,
  normalizeAirdropCriteria,
} from "src/lib/airdrop/constants";

import {
  isAirdropPageSuccess,
  type AirdropPagePayload,
} from "./types";

export type FetchAdminAirdropResult =
  | { ok: true; data: AirdropPagePayload }
  | { ok: false; error: string; unauthorized?: true };

export async function fetchAdminAirdrop(opts: {
  networkErrorMessage: string;
  /** Previsualiza otra audiencia/criterio/límite sin guardar. */
  preview?: { criteria?: string; max_users?: number };
}): Promise<FetchAdminAirdropResult> {
  const params = new URLSearchParams();
  if (opts.preview?.criteria) params.set("criteria", opts.preview.criteria);
  if (opts.preview?.max_users) params.set("max_users", String(opts.preview.max_users));
  const qs = params.toString();
  return fetchSessionJson(`/api/admin/airdrop${qs ? `?${qs}` : ""}`, {
    networkErrorMessage: opts.networkErrorMessage,
    parse: (body) => {
      if (!isAirdropPageSuccess(body)) return null;
      const {
        amount,
        asset,
        source_public_key,
        scheduled_date,
        scheduled_end_date,
        max_users,
        periodicity_months,
        criteria,
        audience,
        users,
      } = body;
      return {
        amount,
        asset: normalizeAirdropAssetCode(asset),
        source_public_key,
        scheduled_date,
        scheduled_end_date: scheduled_end_date ?? null,
        max_users,
        periodicity_months,
        criteria: normalizeAirdropCriteria(criteria),
        audience: normalizeAirdropAudience(),
        users,
      };
    },
  });
}
