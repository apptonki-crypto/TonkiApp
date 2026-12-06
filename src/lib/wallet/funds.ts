import { Prisma } from "src/generated/prisma/client";
import {
  readHorizonUrl,
  readSettlementAssets,
  settlementAssetCode,
  type SettlementAsset,
} from "src/lib/charges/settlement/config";
import {
  assetAmountForPesos,
  formatAssetAmount,
  readMxnPerAsset,
} from "src/lib/charges/settlement/rate";

/** Reserva base de Stellar por entrada (XLM). */
const BASE_RESERVE_XLM = new Prisma.Decimal("0.5");

type HorizonAccount = {
  subentry_count?: number;
  num_sponsoring?: number;
  num_sponsored?: number;
  balances?: {
    asset_type?: string;
    asset_code?: string;
    asset_issuer?: string;
    balance?: string;
    selling_liabilities?: string;
  }[];
};

/** Saldo de la wallet que paga, leído en Horizon. */
export type PayerAccount =
  | { status: "ok"; account: HorizonAccount }
  /** La cuenta aún no existe en la red: no tiene saldo. */
  | { status: "missing" }
  /** Horizon no respondió: no se sabe. */
  | { status: "unavailable" };

/** Lo que cuesta pagar en un activo y si la wallet alcanza. */
export type AssetFunds = {
  asset_code: string;
  /** Monto a enviar; null si no hay tipo de cambio para el activo. */
  amount: string | null;
  /** Saldo que se puede gastar; null si Horizon no respondió. */
  available: string | null;
  /** null cuando falta el monto o el saldo: no se bloquea el pago. */
  enough: boolean | null;
};

function dec(value: unknown): Prisma.Decimal {
  try {
    return new Prisma.Decimal(typeof value === "string" || typeof value === "number" ? value : 0);
  } catch {
    return new Prisma.Decimal(0);
  }
}

export async function readPayerAccount(
  address: string,
  fetchImpl: typeof fetch = fetch,
  horizonUrl = readHorizonUrl()
): Promise<PayerAccount> {
  try {
    const res = await fetchImpl(`${horizonUrl}/accounts/${encodeURIComponent(address)}`, {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (res.status === 404) return { status: "missing" };
    if (!res.ok) return { status: "unavailable" };
    const account = (await res.json().catch(() => null)) as HorizonAccount | null;
    return account ? { status: "ok", account } : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * Saldo que la wallet puede enviar de un activo. En XLM descuenta la reserva mínima
 * (2 + subentradas + patrocinadas por ella − patrocinadas por otro, × 0.5 XLM) y lo
 * comprometido en ofertas. La comisión no se descuenta: la paga Pollar con fee bump.
 */
export function spendableBalance(account: HorizonAccount, asset: SettlementAsset): Prisma.Decimal {
  const line = (account.balances ?? []).find((b) =>
    asset.type === "native"
      ? b.asset_type === "native"
      : b.asset_type !== "native" && b.asset_code === asset.code && b.asset_issuer === asset.issuer
  );
  if (!line) return new Prisma.Decimal(0);
  let spendable = dec(line.balance).sub(dec(line.selling_liabilities));
  if (asset.type === "native") {
    const entries =
      2 +
      (account.subentry_count ?? 0) +
      (account.num_sponsoring ?? 0) -
      (account.num_sponsored ?? 0);
    spendable = spendable.sub(BASE_RESERVE_XLM.mul(Math.max(0, entries)));
  }
  return Prisma.Decimal.max(spendable, 0);
}

/** Compara un monto contra el saldo gastable. Sin saldo conocido, `enough` es null. */
export function fundsFor(
  payer: PayerAccount,
  asset: SettlementAsset,
  amount: Prisma.Decimal | null
): AssetFunds {
  const available =
    payer.status === "ok"
      ? spendableBalance(payer.account, asset)
      : payer.status === "missing"
        ? new Prisma.Decimal(0)
        : null;
  return {
    asset_code: settlementAssetCode(asset),
    amount: amount ? formatAssetAmount(amount) : null,
    available: available ? formatAssetAmount(available) : null,
    enough: amount && available ? available.gte(amount) : null,
  };
}

/**
 * Para cada activo habilitado: cuánto hay que enviar por `pesos` y si la wallet alcanza.
 * Es informativo: el monto que vale es el del intent, que se cotiza al bloquear.
 */
export async function quotePayerFunds(
  pesos: Prisma.Decimal | number | string,
  payerAddress: string | null,
  deps: { fetchImpl?: typeof fetch; readRate?: typeof readMxnPerAsset } = {}
): Promise<AssetFunds[]> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const readRate = deps.readRate ?? readMxnPerAsset;
  const payer: PayerAccount = payerAddress
    ? await readPayerAccount(payerAddress, fetchImpl)
    : { status: "unavailable" };
  return Promise.all(
    readSettlementAssets().map(async (asset) => {
      let amount: Prisma.Decimal | null = null;
      try {
        amount = assetAmountForPesos(pesos, await readRate(asset, fetchImpl));
      } catch {
        amount = null;
      }
      return fundsFor(payer, asset, amount);
    })
  );
}

/**
 * Saldo de la wallet que paga contra el monto ya bloqueado en un intent. Sin dirección
 * de wallet devuelve null: el cliente paga igual y Pollar decide.
 */
export async function payerFundsForIntent(
  intent: { asset: SettlementAsset; amount: string },
  payerAddress: string | null | undefined,
  readPayer: (address: string) => Promise<PayerAccount> = (a) => readPayerAccount(a)
): Promise<AssetFunds | null> {
  const address = payerAddress?.trim();
  if (!address) return null;
  return fundsFor(await readPayer(address), intent.asset, new Prisma.Decimal(intent.amount));
}
