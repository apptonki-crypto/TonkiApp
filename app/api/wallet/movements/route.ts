import { z } from "zod";

import { apiError, apiSuccess } from "src/lib/api/response";
import { readSettlementNetwork } from "src/lib/charges/settlement/config";
import { WalletUnavailableError } from "src/lib/wallet/horizon";
import { readSessionWallet } from "src/lib/wallet/session";
import { explorerUrlFor, readWalletMovements } from "src/lib/wallet/summary";

export const dynamic = "force-dynamic";

const cursorSchema = z.string().regex(/^\d{1,30}$/);

/** Historial de pagos de la wallet, más recientes primero, en páginas por cursor. */
export async function GET(request: Request) {
  const auth = await readSessionWallet();
  if (!auth.ok) return auth.response;

  const rawCursor = new URL(request.url).searchParams.get("cursor");
  let cursor: string | null = null;
  if (rawCursor) {
    const parsed = cursorSchema.safeParse(rawCursor);
    if (!parsed.success) return apiError("Cursor inválido", 400);
    cursor = parsed.data;
  }

  if (!auth.address) {
    return apiSuccess({
      movements: [],
      next_cursor: null,
      explorer_url: explorerUrlFor(readSettlementNetwork()),
    });
  }

  try {
    const page = await readWalletMovements(auth.address, cursor);
    return apiSuccess(page);
  } catch (err) {
    if (err instanceof WalletUnavailableError) {
      return apiError("No pudimos consultar tus movimientos en Stellar. Intenta de nuevo.", 503);
    }
    console.error("[api/wallet/movements]", err);
    return apiError("Error al cargar los movimientos", 500);
  }
}
