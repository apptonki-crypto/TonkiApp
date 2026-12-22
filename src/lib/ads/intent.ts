import { Prisma } from "src/generated/prisma/client";
import { assetFromColumns } from "src/lib/charges/settlement/intent";
import { settlementAssetCode } from "src/lib/charges/settlement/config";
import { formatAssetAmount } from "src/lib/charges/settlement/rate";
import type { AdPaymentIntent } from "src/lib/ads/types";
import { payerFundsForIntent, readPayerAccount } from "src/lib/wallet/funds";

export type BookingPaymentColumns = {
  hold_expires_at: Date;
  pay_asset_code: string | null;
  pay_asset_issuer: string | null;
  pay_amount: Prisma.Decimal | null;
  pay_destination: string | null;
  pay_memo: string | null;
  pay_network: string | null;
};

/** Pago congelado de una reserva. null si a la fila le falta algún dato del pago. */
export function intentFromBooking(row: BookingPaymentColumns): AdPaymentIntent | null {
  const asset = assetFromColumns(row.pay_asset_code, row.pay_asset_issuer);
  if (!asset || !row.pay_amount || !row.pay_destination || !row.pay_memo) return null;
  return {
    destination: row.pay_destination,
    memo: row.pay_memo,
    network: row.pay_network === "mainnet" ? "mainnet" : "testnet",
    asset:
      asset.type === "native"
        ? { type: "native" }
        : { type: asset.type, code: asset.code, issuer: asset.issuer },
    asset_code: settlementAssetCode(asset),
    amount: formatAssetAmount(row.pay_amount),
    expires_at: row.hold_expires_at.toISOString(),
  };
}

/** Agrega el saldo de la wallet del negocio contra el monto (lo lee de Horizon). */
export async function withPayerFunds(
  intent: AdPaymentIntent,
  payerAddress: string | null | undefined,
  readPayer: typeof readPayerAccount = readPayerAccount
): Promise<AdPaymentIntent> {
  return { ...intent, payer_funds: await payerFundsForIntent(intent, payerAddress, readPayer) };
}
