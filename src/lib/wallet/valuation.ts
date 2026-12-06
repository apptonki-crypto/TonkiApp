import { Prisma } from "src/generated/prisma/client";

import type { SettlementAsset } from "src/lib/charges/settlement/config";
import {
  hasPinnedRates,
  pinnedMxnPerAsset,
  readMxnPerAsset,
} from "src/lib/charges/settlement/rate";
import type { RawBalance } from "src/lib/wallet/horizon";
import type { WalletBalance } from "src/lib/wallet/types";

function asSettlementAsset(balance: RawBalance): SettlementAsset {
  if (balance.asset_issuer === null) return { type: "native" };
  return {
    type: balance.asset_code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    code: balance.asset_code,
    issuer: balance.asset_issuer,
  };
}

/**
 * Pesos por unidad, con la misma fuente que los cobros. Con tipos de cambio fijos
 * (testnet, demos) solo se valúan los activos que tienen uno: mezclarlos con precios
 * reales daría un total falso.
 */
async function mxnPerUnit(
  balance: RawBalance,
  fetchImpl: typeof fetch
): Promise<Prisma.Decimal | null> {
  if (hasPinnedRates() && !pinnedMxnPerAsset(asSettlementAsset(balance))) return null;
  try {
    return await readMxnPerAsset(asSettlementAsset(balance), fetchImpl);
  } catch {
    return null;
  }
}

export async function valueBalances(
  balances: RawBalance[],
  fetchImpl: typeof fetch = fetch
): Promise<{ balances: WalletBalance[]; total_mxn: string | null }> {
  const valued = await Promise.all(
    balances.map(async (balance): Promise<WalletBalance> => {
      const rate = await mxnPerUnit(balance, fetchImpl);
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
