import { handleReactivationCron } from "src/lib/coupons/reactivation-cron";

export const dynamic = "force-dynamic";

// Vercel Cron envía GET con `Authorization: Bearer $CRON_SECRET`.
export async function GET(request: Request) {
  return handleReactivationCron(request);
}

export async function POST(request: Request) {
  return handleReactivationCron(request);
}
