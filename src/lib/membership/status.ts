import prisma from "src/lib/db";
import { PAY_STATUS_CONFIRMED } from "src/lib/charges/settlement/config";

export type MembershipStatus = { active: boolean; expires_at: string | null };

export async function getMembershipExpiry(adminId: string): Promise<Date | null> {
  const row = await prisma.membership.findFirst({
    where: { admin_id: adminId, pay_status: PAY_STATUS_CONFIRMED },
    orderBy: { expires_at: "desc" },
    select: { expires_at: true },
  });
  return row?.expires_at ?? null;
}

export async function getMembershipStatus(
  adminId: string,
  now: Date = new Date()
): Promise<MembershipStatus> {
  const expires = await getMembershipExpiry(adminId);
  return {
    active: !!expires && expires.getTime() > now.getTime(),
    expires_at: expires ? expires.toISOString() : null,
  };
}

export async function hasActiveMembership(adminId: string): Promise<boolean> {
  return (await getMembershipStatus(adminId)).active;
}
