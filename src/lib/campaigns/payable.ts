import prisma from "src/lib/db";

/** Estados del campaign desde los que ya se puede pagar. */
const PAYABLE_STATUSES = ["reconciled", "pending_approval", "approved"];

export type PayableResult = { ok: true } | { ok: false; status: 409 | 404; error: string };

/**
 * Guard del pago: llamarlo antes de crear o enviar payouts. Faltante o retiro pendiente
 * bloquea el pago. Además de la conciliación guardada revisa en vivo los retiros pendientes,
 * porque uno nuevo después de conciliar también debe frenar el pago.
 */
export async function assertCampaignPayable(campaignId: string): Promise<PayableResult> {
  const [campaign, pendingWithdraws] = await Promise.all([
    prisma.campaign.findUnique({
      where: { campaign_id: campaignId },
      select: {
        status: true,
        reconciliation: { select: { status: true, shortfall: true, has_pending_withdraw: true, reason: true } },
      },
    }),
    prisma.campaignLedgerEntry.count({
      where: { campaign_id: campaignId, kind: "withdraw", status: "pending" },
    }),
  ]);
  if (!campaign) return { ok: false, status: 404, error: "Ese campaign no existe." };

  const rec = campaign.reconciliation;
  if (!rec) return { ok: false, status: 409, error: "Falta conciliar el campaign." };
  if (rec.status !== "ok" || rec.shortfall.gt(0) || rec.has_pending_withdraw) {
    return { ok: false, status: 409, error: rec.reason ?? "La conciliación del campaign está bloqueada." };
  }
  if (pendingWithdraws > 0) {
    return { ok: false, status: 409, error: "Hay un retiro pendiente de Blend." };
  }
  if (!PAYABLE_STATUSES.includes(campaign.status)) {
    return { ok: false, status: 409, error: `El campaign no se puede pagar: está ${campaign.status}.` };
  }
  return { ok: true };
}
