import { apiError, apiSuccess } from "src/lib/api/response";
import { WalletUnavailableError } from "src/lib/wallet/horizon";
import { readSessionWallet } from "src/lib/wallet/session";
import { readWalletSummary } from "src/lib/wallet/summary";

export const dynamic = "force-dynamic";

/** Saldos de la wallet Stellar de la sesión, con su valor aproximado en pesos. */
export async function GET() {
  const auth = await readSessionWallet();
  if (!auth.ok) return auth.response;
  try {
    const wallet = await readWalletSummary(auth.address);
    return apiSuccess({ wallet });
  } catch (err) {
    if (err instanceof WalletUnavailableError) {
      return apiError("No pudimos consultar tu wallet en Stellar. Intenta de nuevo.", 503);
    }
    console.error("[api/wallet]", err);
    return apiError("Error al cargar la wallet", 500);
  }
}
