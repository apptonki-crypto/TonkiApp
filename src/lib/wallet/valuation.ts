import { Prisma } from "src/generated/prisma/client";

import type { SettlementAsset } from "src/lib/charges/settlement/config";
import { readMxnPerAsset } from "src/lib/charges/settlement/rate";
import type { RawBalance } from "src/lib/wallet/horizon";
import type { WalletBalance } from "src/lib/wallet/types";

function isSettlementAsset(balance: RawBalance, settlement: SettlementAsset): boolean {
  if (settlement.type === "native") return balance.asset_issuer === null;
  return (
    balance.asset_code === settlement.code && balance.asset_issuer === settlement.issuer
  );
}

function asSettlementAsset(balance: RawBalance): SettlementAsset {
  if (balance.asset_issuer === null) return { type: "native" };
  return {
    type: balance.asset_code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    code: balance.asset_code,
    issuer: balance.asset_issuer,
  };
}

/**
 * Pesos por unidad, con la misma fuente que los cobros. `PAYMENT_MXN_PER_ASSET` fija el
 * precio solo del activo de cobro: aplicarlo a otro activo daría un valor falso.
 */
async function mxnPerUnit(
  balance: RawBalance,
  settlement: SettlementAsset,
  fetchImpl: typeof fetch
): Promise<Prisma.Decimal | null> {
  const pinned = Boolean(process.env.PAYMENT_MXN_PER_ASSET?.trim());
  if (pinned && !isSettlementAsset(balance, settlement)) return null;
  try {
    return await readMxnPerAsset(asSettlementAsset(balance), fetchImpl);
  } catch {
    return null;
  }
}

export async function valueBalances(
  balances: RawBalance[],
  settlement: SettlementAsset,
  fetchImpl: typeof fetch = fetch
): Promise<{ balances: WalletBalance[]; total_mxn: string | null }> {
  const valued = await Promise.all(
    balances.map(async (balance): Promise<WalletBalance> => {
      const rate = await mxnPerUnit(balance, settlement, fetchImpl);
      if (!rate) return { ...balance, mxn_value: null };
      return {
        ...balance,
        mxn_value: new Prisma.Decimal(balance.amount).mul(rate).toFixed(2),
      };
    })
  );
  const priced = valued.flatMap((b) => (b.mxn_value === null ? [] : [b.mxn_value]));
  const total = priced.length
    ? priced.reduce((sum, v) => sum.add(v), new Prisma.Decimal(0)).toFixed(2)
    : null;
  return { balances: valued, total_mxn: total };
}
