import { redirect } from "next/navigation";

import { getSessionFromCookies } from "src/lib/auth/session";
import { hasActiveMembership } from "src/lib/membership/status";

export const MEMBERSHIP_PAGE = "/admin/dashboard?membresia=1";

/** Para layouts de servidor de las páginas de pago: sin membresía vigente manda al dashboard. */
export async function redirectIfMembershipMissing(): Promise<void> {
  const session = await getSessionFromCookies();
  if (!session || session.role !== "admin") return;
  if (!(await hasActiveMembership(session.userId))) redirect(MEMBERSHIP_PAGE);
}
