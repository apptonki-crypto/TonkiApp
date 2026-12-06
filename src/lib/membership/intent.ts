import prisma from "src/lib/db";
import {
  PAY_ASSET_UNAVAILABLE,
  PAY_STATUS_AWAITING,
  createPaymentMemo,
  pickSettlementAsset,
  readHorizonUrl,
  readSettlementNetwork,
  settlementAssetCode,
  STELLAR_ACCOUNT_PATTERN,
} from "src/lib/charges/settlement/config";
import { checkDestinationAccount } from "src/lib/charges/settlement/horizon";
import {
  RateUnavailableError,
  assetAmountForPesos,
  formatAssetAmount,
  readMxnPerAsset,
} from "src/lib/charges/settlement/rate";
import type { PaymentIntent } from "src/lib/charges/types";
import { readMembershipPriceMxn, readMembershipWallet } from "src/lib/membership/config";
import { payerFundsForIntent, readPayerAccount } from "src/lib/wallet/funds";

export type MembershipIntentResult =
  | { ok: true; intent: PaymentIntent }
  | { ok: false; status: number; error: string };

/**
 * Congela monto, destino y memo para pagar la membresía. Cada intento crea un registro nuevo,
 * así que cambiar de activo (`requestedAsset`, un código de `PAYMENT_ASSETS`) solo crea otro.
 */
export async function lockMembershipIntent(
  adminId: string,
  deps: {
    readRate?: typeof readMxnPerAsset;
    now?: () => Date;
    checkDestination?: typeof checkDestinationAccount;
    readPayer?: typeof readPayerAccount;
  } = {},
  requestedAsset: string | null = null
): Promise<MembershipIntentResult> {
  const destination = readMembershipWallet();
  if (!destination || !STELLAR_ACCOUNT_PATTERN.test(destination)) {
    return { ok: false, status: 503, error: "La membresía no está disponible por ahora." };
  }
  const asset = pickSettlementAsset(requestedAsset);
  if (!asset) return { ok: false, status: 400, error: PAY_ASSET_UNAVAILABLE };
  const network = readSettlementNetwork();
  const destinationCheck = await (deps.checkDestination ?? checkDestinationAccount)(
    readHorizonUrl(network),
    destination,
    asset
  );
  if (destinationCheck === "missing" || destinationCheck === "no_trustline") {
    console.error(
      `[membresia] MEMBERSHIP_WALLET_ADDRESS ${destination} no puede recibir el pago en ${network}: ${
        destinationCheck === "missing" ? "la cuenta no existe" : `sin línea de confianza para ${settlementAssetCode(asset)}`
      }`
    );
    return { ok: false, status: 503, error: "La membresía no está disponible por ahora." };
  }
  let rate;
  try {
    rate = await (deps.readRate ?? readMxnPerAsset)(asset);
  } catch (err) {
    if (err instanceof RateUnavailableError) {
      return { ok: false, status: 503, error: "No pudimos cotizar el pago. Intenta de nuevo." };
    }
    throw err;
  }
  const amount = assetAmountForPesos(readMembershipPriceMxn(), rate);
  const memo = createPaymentMemo();
  const now = (deps.now ?? (() => new Date()))();

  await prisma.membership.create({
    data: {
      admin_id: adminId,
      amount_mxn: readMembershipPriceMxn(),
      pay_asset_code: asset.type === "native" ? "XLM" : asset.code,
      pay_asset_issuer: asset.type === "native" ? null : asset.issuer,
      pay_amount: amount,
      pay_rate_mxn: rate,
      pay_destination: destination,
      pay_memo: memo,
      pay_network: network,
      pay_status: PAY_STATUS_AWAITING,
    },
  });

  const intent: PaymentIntent = {
    destination,
    memo,
    network,
    asset:
      asset.type === "native"
        ? { type: "native" }
        : { type: asset.type, code: asset.code, issuer: asset.issuer },
    asset_code: settlementAssetCode(asset),
    amount: formatAssetAmount(amount),
    rate_mxn: rate.toFixed(2),
    expires_at: new Date(now.getTime() + 30 * 60 * 1000).toISOString(),
  };
  const payer = await prisma.user.findUnique({
    where: { user_id: adminId },
    select: { wallet_address: true },
  });
  return {
    ok: true,
    intent: {
      ...intent,
      payer_funds: await payerFundsForIntent(intent, payer?.wallet_address, deps.readPayer),
    },
  };
}
