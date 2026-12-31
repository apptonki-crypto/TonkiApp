import { handleCampaignBlendCron } from "src/lib/campaigns/blend-cron";

export const dynamic = "force-dynamic";
// Espera la confirmación de cada transacción de Blend (hasta ~45 s cada una).
export const maxDuration = 300;

// El scheduler envía `Authorization: Bearer $CRON_SECRET`. Conviene correrlo cada 5 minutos,
// antes del de conciliación.
export async function GET(request: Request) {
  return handleCampaignBlendCron(request);
}

export async function POST(request: Request) {
  return handleCampaignBlendCron(request);
}
