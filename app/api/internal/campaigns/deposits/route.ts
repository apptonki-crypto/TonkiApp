import { handleDepositScanCron } from "src/lib/campaigns/deposit-scan";

export const dynamic = "force-dynamic";

// El scheduler envía `Authorization: Bearer $CRON_SECRET`. Conviene correrlo cada minuto.
export async function GET(request: Request) {
  return handleDepositScanCron(request);
}

export async function POST(request: Request) {
  return handleDepositScanCron(request);
}
