import { fetchSessionJson } from "src/lib/api/fetchSessionJson";
import type { WalletMovementsPage, WalletSummary } from "src/lib/wallet/types";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function fetchWalletSummaryClient() {
  return fetchSessionJson<WalletSummary>("/api/wallet", {
    networkErrorMessage: "Sin conexión. No pudimos cargar tu wallet.",
    parse: (body) => {
      const wallet = isObject(body) ? body.wallet : null;
      if (!isObject(wallet) || !Array.isArray(wallet.balances)) return null;
      return wallet as WalletSummary;
    },
  });
}

export function fetchWalletMovementsClient(cursor: string | null) {
  const url = cursor
    ? `/api/wallet/movements?cursor=${encodeURIComponent(cursor)}`
    : "/api/wallet/movements";
  return fetchSessionJson<WalletMovementsPage>(url, {
    networkErrorMessage: "Sin conexión. No pudimos cargar tus movimientos.",
    parse: (body) => {
      if (!isObject(body) || !Array.isArray(body.movements)) return null;
      return {
        movements: body.movements as WalletMovementsPage["movements"],
        next_cursor: typeof body.next_cursor === "string" ? body.next_cursor : null,
        explorer_url: typeof body.explorer_url === "string" ? body.explorer_url : "",
      };
    },
  });
}
