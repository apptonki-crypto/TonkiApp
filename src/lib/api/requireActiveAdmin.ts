import prisma from "src/lib/db";
import { apiError } from "src/lib/api/response";
import { getSessionUserId } from "src/lib/auth/session";
import { MEMBERSHIP_REQUIRED_MESSAGE } from "src/lib/membership/config";
import { hasActiveMembership } from "src/lib/membership/status";

/**
 * Sesión válida + usuario activo en BD con `type === "admin"` (fuente de verdad para escritura).
 */
export async function requireActiveAdminSession() {
  const userId = await getSessionUserId();
  if (!userId) {
    return { ok: false as const, response: apiError("No autenticado", 401) };
  }

  const user = await prisma.user.findUnique({
    where: { user_id: userId },
  });

  if (!user || user.status !== "active") {
    return { ok: false as const, response: apiError("Cuenta suspendida", 403) };
  }

  if (user.type !== "admin") {
    return { ok: false as const, response: apiError("Prohibido", 403) };
  }

  return { ok: true as const, userId };
}

/** Como `requireActiveAdminSession`, pero exige membresía vigente (402 si no). */
export async function requireActiveMemberAdminSession() {
  const gate = await requireActiveAdminSession();
  if (!gate.ok) return gate;
  if (!(await hasActiveMembership(gate.userId))) {
    return {
      ok: false as const,
      response: apiError(MEMBERSHIP_REQUIRED_MESSAGE, 402),
    };
  }
  return gate;
}
