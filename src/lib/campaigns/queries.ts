import { campaignSelect, toCampaignView, type CampaignView } from "src/lib/campaigns/view";
import prisma from "src/lib/db";

/** Mis campaigns, recientes primero (índice admin_id, created_at). */
export async function listAdminCampaigns(adminId: string, now: Date): Promise<CampaignView[]> {
  const rows = await prisma.campaign.findMany({
    where: { admin_id: adminId },
    orderBy: { created_at: "desc" },
    take: 100,
    select: campaignSelect,
  });
  return rows.map((r) => toCampaignView(r, now));
}

/** Un campaign del negocio; nulo si no existe o es de otro. */
export async function getAdminCampaign(adminId: string, campaignId: string, now: Date): Promise<CampaignView | null> {
  const row = await prisma.campaign.findFirst({
    where: { campaign_id: campaignId, admin_id: adminId },
    select: campaignSelect,
  });
  return row ? toCampaignView(row, now) : null;
}
