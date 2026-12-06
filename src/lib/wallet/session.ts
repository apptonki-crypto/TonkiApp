import prisma from "src/lib/db";
import { apiError } from "src/lib/api/response";
import { getSessionUserId } from "src/lib/auth/session";
import { STELLAR_ACCOUNT_PATTERN } from "src/lib/charges/settlement/config";

/** Cualquier cuenta activa (cliente, negocio o mesero) puede ver su propia wallet. */
export async function readSessionWallet() {
  const userId = await getSessionUserId();
  if (!userId) {
    return { ok: false as const, response: apiError("No autenticado", 401) };
  }
  const user = await prisma.user.findUnique({
    where: { user_id: userId },
    select: { status: true, wallet_address: true },
  });
  if (!user || user.status !== "active") {
    return { ok: false as const, response: apiError("Cuenta suspendida", 403) };
  }
  const raw = user.wallet_address?.trim() ?? "";
  return {
    ok: true as const,
    address: STELLAR_ACCOUNT_PATTERN.test(raw) ? raw : null,
  };
}
