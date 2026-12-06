import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { requireActiveAdminSession } from "src/lib/api/requireActiveAdmin";
import { apiError, apiSuccess } from "src/lib/api/response";
import { readSettlementAssetCodes } from "src/lib/charges/settlement/config";
import { MEMBERSHIP_DAYS, readMembershipPriceMxn } from "src/lib/membership/config";
import { needsRenewalFundsAlert, readMembershipFunds } from "src/lib/membership/funds";
import { getMembershipStatus } from "src/lib/membership/status";

export async function GET() {
  try {
    const gate = await requireActiveAdminSession();
    if (!gate.ok) return gate.response;
    const [status, funds] = await Promise.all([
      getMembershipStatus(gate.userId),
      readMembershipFunds(gate.userId),
    ]);
    return apiSuccess({
      membership: {
        ...status,
        price_mxn: readMembershipPriceMxn(),
        days: MEMBERSHIP_DAYS,
        pay_assets: readSettlementAssetCodes(),
        funds,
        renewal_funds_alert: needsRenewalFundsAlert(status, funds),
      },
    });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/admin/membership GET]", err);
    if (infra) return infra;
    return apiError("Error al cargar la membresía", 500);
  }
}
