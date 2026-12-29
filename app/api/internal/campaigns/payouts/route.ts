import { handleCampaignPayoutCron } from "src/lib/campaigns/payouts-cron";

export const dynamic = "force-dynamic";
// Cada pago espera su ledger (~5 s); hasta 25 por corrida.
export const maxDuration = 300;

// El scheduler envía `Authorization: Bearer $CRON_SECRET`. Conviene correrlo cada 5 minutos.
export async function GET(request: Request) {
  return handleCampaignPayoutCron(request);
}

export async function POST(request: Request) {
  return handleCampaignPayoutCron(request);
}
