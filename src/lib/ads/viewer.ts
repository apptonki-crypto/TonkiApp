import { apiError } from "src/lib/api/response";
import { getSessionFromCookies } from "src/lib/auth/session";
import prisma from "src/lib/db";

/**
 * Cualquier cuenta activa con sesión (cliente, negocio o mesero), como el feed.
 * Ver la tira y registrar eventos no exige un rol: el evento necesita un usuario para deduplicar.
 */
export async function requireActiveViewerSession() {
  const session = await getSessionFromCookies();
  if (!session) return { ok: false as const, response: apiError("No autenticado", 401) };
  const user = await prisma.user.findUnique({
    where: { user_id: session.userId },
    select: { status: true },
  });
  if (!user || user.status !== "active") {
    return { ok: false as const, response: apiError("Cuenta suspendida", 403) };
  }
  return { ok: true as const, userId: session.userId };
}
