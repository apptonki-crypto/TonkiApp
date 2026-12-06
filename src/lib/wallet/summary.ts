import type { PollarNetwork } from "src/lib/auth/pollarPublicConfig";
import {
  readHorizonUrl,
  readSettlementAsset,
  readSettlementNetwork,
} from "src/lib/charges/settlement/config";
import { fetchAccountMovements, fetchAccountSnapshot } from "src/lib/wallet/horizon";
import { valueBalances } from "src/lib/wallet/valuation";
import type { WalletMovementsPage, WalletSummary } from "src/lib/wallet/types";

export function explorerUrlFor(network: PollarNetwork): string {
  return `https://stellar.expert/explorer/${network === "mainnet" ? "public" : "testnet"}`;
}

/** Las wallets son de Pollar, así que se leen en la red de Pollar. */
export async function readWalletSummary(
  address: string | null,
  fetchImpl: typeof fetch = fetch
): Promise<WalletSummary> {
  const network = readSettlementNetwork();
  const base = {
    address,
    network,
    explorer_url: explorerUrlFor(network),
  };
  if (!address) return { ...base, funded: false, balances: [], total_mxn: null };

  const snapshot = await fetchAccountSnapshot(readHorizonUrl(network), address, fetchImpl);
  if (!snapshot.funded) return { ...base, funded: false, balances: [], total_mxn: null };

  const valued = await valueBalances(snapshot.balances, readSettlementAsset(), fetchImpl);
  return { ...base, funded: true, ...valued };
}

export async function readWalletMovements(
  address: string,
  cursor: string | null,
  fetchImpl: typeof fetch = fetch
): Promise<WalletMovementsPage> {
  const network = readSettlementNetwork();
  const page = await fetchAccountMovements(
    readHorizonUrl(network),
    address,
    cursor,
    fetchImpl
  );
  return { ...page, explorer_url: explorerUrlFor(network) };
}
