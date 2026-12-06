import { PAYMENT_MEMO_PREFIX } from "src/lib/charges/settlement/config";
import type { WalletMovement } from "src/lib/wallet/types";

export const MOVEMENTS_PAGE_SIZE = 20;

export class WalletUnavailableError extends Error {
  constructor() {
    super("wallet_unavailable");
    this.name = "WalletUnavailableError";
  }
}

export type RawBalance = {
  asset_code: string;
  asset_issuer: string | null;
  amount: string;
};

export type AccountSnapshot =
  | { funded: false }
  | { funded: true; balances: RawBalance[] };

type HorizonBalance = {
  balance?: unknown;
  asset_type?: unknown;
  asset_code?: unknown;
  asset_issuer?: unknown;
};

type HorizonPaymentRecord = {
  id?: unknown;
  paging_token?: unknown;
  type?: unknown;
  created_at?: unknown;
  transaction_hash?: unknown;
  transaction_successful?: unknown;
  from?: unknown;
  to?: unknown;
  amount?: unknown;
  asset_type?: unknown;
  asset_code?: unknown;
  source_amount?: unknown;
  source_asset_type?: unknown;
  source_asset_code?: unknown;
  funder?: unknown;
  account?: unknown;
  starting_balance?: unknown;
  transaction?: { memo?: unknown; memo_type?: unknown };
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function assetCodeOf(type: unknown, code: unknown): string | null {
  if (type === "native") return "XLM";
  return str(code);
}

/** XLM primero; luego por código. Pools de liquidez no son saldos de la wallet. */
export function parseAccountBalances(body: unknown): RawBalance[] {
  const list = (body as { balances?: unknown })?.balances;
  if (!Array.isArray(list)) return [];
  const balances: RawBalance[] = [];
  for (const item of list as HorizonBalance[]) {
    const amount = str(item.balance);
    const code = assetCodeOf(item.asset_type, item.asset_code);
    if (!amount || !code) continue;
    balances.push({
      asset_code: code,
      asset_issuer: item.asset_type === "native" ? null : str(item.asset_issuer),
      amount,
    });
  }
  return balances.sort((a, b) => {
    if (a.asset_issuer === null) return -1;
    if (b.asset_issuer === null) return 1;
    return a.asset_code.localeCompare(b.asset_code);
  });
}

/** Un registro de `/accounts/{id}/payments?join=transactions`, visto desde `address`. */
export function parsePaymentRecord(
  record: HorizonPaymentRecord,
  address: string
): WalletMovement | null {
  if (record.transaction_successful === false) return null;
  const id = str(record.paging_token) ?? str(record.id);
  const createdAt = str(record.created_at);
  const txHash = str(record.transaction_hash);
  if (!id || !createdAt || !txHash) return null;

  const memo =
    record.transaction?.memo_type === "text" ? str(record.transaction.memo) : null;
  const base = {
    id,
    created_at: createdAt,
    tx_hash: txHash,
    memo,
    tonki_charge: Boolean(memo?.startsWith(PAYMENT_MEMO_PREFIX)),
  };

  if (record.type === "create_account") {
    const funder = str(record.funder);
    const account = str(record.account);
    const amount = str(record.starting_balance);
    if (!funder || !account || !amount) return null;
    const incoming = account === address;
    return {
      ...base,
      type: "create_account",
      direction: incoming ? "in" : "out",
      amount,
      asset_code: "XLM",
      counterparty: incoming ? funder : account,
    };
  }

  const isPath =
    record.type === "path_payment_strict_send" ||
    record.type === "path_payment_strict_receive";
  if (record.type !== "payment" && !isPath) return null;

  const from = str(record.from);
  const to = str(record.to);
  if (!from || !to) return null;

  // Lo que llega a la wallet se cuenta con el activo recibido; lo que sale, con el enviado.
  if (to === address) {
    const amount = str(record.amount);
    const code = assetCodeOf(record.asset_type, record.asset_code);
    if (!amount || !code) return null;
    return {
      ...base,
      type: isPath ? "path_payment" : "payment",
      direction: "in",
      amount,
      asset_code: code,
      counterparty: from === address ? null : from,
    };
  }
  if (from !== address) return null;

  const amount = isPath ? str(record.source_amount) : str(record.amount);
  const code = isPath
    ? assetCodeOf(record.source_asset_type, record.source_asset_code)
    : assetCodeOf(record.asset_type, record.asset_code);
  if (!amount || !code) return null;
  return {
    ...base,
    type: isPath ? "path_payment" : "payment",
    direction: "out",
    amount,
    asset_code: code,
    counterparty: to,
  };
}

async function getJson(
  fetchImpl: typeof fetch,
  url: string
): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
  } catch {
    throw new WalletUnavailableError();
  }
  if (res.status === 404) return { status: 404, body: null };
  if (!res.ok) throw new WalletUnavailableError();
  const body = await res.json().catch(() => null);
  if (body === null) throw new WalletUnavailableError();
  return { status: res.status, body };
}

export async function fetchAccountSnapshot(
  horizonUrl: string,
  address: string,
  fetchImpl: typeof fetch = fetch
): Promise<AccountSnapshot> {
  const { status, body } = await getJson(
    fetchImpl,
    `${horizonUrl}/accounts/${encodeURIComponent(address)}`
  );
  if (status === 404) return { funded: false };
  return { funded: true, balances: parseAccountBalances(body) };
}

/** Más recientes primero. `cursor` es el `paging_token` del último movimiento visto. */
export async function fetchAccountMovements(
  horizonUrl: string,
  address: string,
  cursor: string | null,
  fetchImpl: typeof fetch = fetch,
  limit = MOVEMENTS_PAGE_SIZE
): Promise<{ movements: WalletMovement[]; next_cursor: string | null }> {
  const params = new URLSearchParams({
    order: "desc",
    limit: String(limit),
    join: "transactions",
  });
  if (cursor) params.set("cursor", cursor);
  const { status, body } = await getJson(
    fetchImpl,
    `${horizonUrl}/accounts/${encodeURIComponent(address)}/payments?${params}`
  );
  if (status === 404) return { movements: [], next_cursor: null };

  const records = (body as { _embedded?: { records?: unknown } })?._embedded?.records;
  if (!Array.isArray(records)) return { movements: [], next_cursor: null };

  const movements = (records as HorizonPaymentRecord[]).flatMap((record) => {
    const movement = parsePaymentRecord(record, address);
    return movement ? [movement] : [];
  });
  // La página puede traer operaciones que no mostramos (account_merge), así que el
  // cursor sale del último registro crudo, no del último movimiento.
  const last = records[records.length - 1] as HorizonPaymentRecord | undefined;
  const next = records.length === limit ? str(last?.paging_token) : null;
  return { movements, next_cursor: next };
}
