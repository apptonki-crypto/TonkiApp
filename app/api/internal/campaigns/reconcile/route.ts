import { handleReconcileCron } from "src/lib/campaigns/reconcile-cron";

export const dynamic = "force-dynamic";

// Vercel Cron envía GET con `Authorization: Bearer $CRON_SECRET`.
export async function GET(request: Request) {
  return handleReconcileCron(request);
}

export async function POST(request: Request) {
  return handleReconcileCron(request);
}
