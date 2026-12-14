import { Prisma } from "src/generated/prisma/client";
import { assertCampaignPayable } from "src/lib/campaigns/payable";
import { snapshotEntriesHash } from "src/lib/campaigns/snapshot-math";
import prisma from "src/lib/db";

export type DistributionAuth =
  | { ok: true; snapshotId: string }
  | { ok: false; status: 404 | 409; error: string };

const deny = (error: string): DistributionAuth => ({ ok: false, status: 409, error: `Distribución no autorizada: ${error}` });

/**
 * Guard que el envío de payouts DEBE llamar. Exige: campaign aprobado, snapshot aprobado por el
 * comercio dueño, entries intactas (hash y suma), y campaign pagable (sin faltante ni retiro pendiente).
 */
export async function assertDistributionAuthorized(campaignId: string): Promise<DistributionAuth> {
  const campaign = await prisma.campaign.findUnique({
    where: { campaign_id: campaignId },
    select: {
      status: true,
      admin_id: true,
      snapshot: {
        select: {
          snapshot_id: true,
          status: true,
          approved_by_user_id: true,
          entries_hash: true,
          total_customers_amount: true,
          entries: {
            orderBy: { rank: "asc" },
            select: {
              user_id: true,
              wallet_address: true,
              qualified_visits: true,
              tonkis: true,
              spent: true,
              score: true,
              rank: true,
              amount: true,
            },
          },
        },
      },
    },
  });
  if (!campaign) return { ok: false, status: 404, error: "Ese campaign no existe." };
  if (campaign.status !== "approved") return deny(`el campaign está ${campaign.status}, no aprobado.`);

  const snap = campaign.snapshot;
  if (!snap) return deny("no hay snapshot de elegibles.");
  if (snap.status !== "approved") return deny(`el snapshot está ${snap.status}, no aprobado.`);
  if (!snap.approved_by_user_id || snap.approved_by_user_id !== campaign.admin_id) {
    return deny("el snapshot no fue aprobado por el comercio dueño.");
  }
  if (snapshotEntriesHash(snap.entries) !== snap.entries_hash) {
    return deny("los elegibles no coinciden con el snapshot aprobado.");
  }
  const sum = snap.entries.reduce((acc, e) => acc.plus(e.amount), new Prisma.Decimal(0));
  if (!sum.eq(snap.total_customers_amount)) {
    return deny("la suma de los montos no coincide con el total aprobado.");
  }
  const payable = await assertCampaignPayable(campaignId);
  if (!payable.ok) return deny(payable.error);
  return { ok: true, snapshotId: snap.snapshot_id };
}
