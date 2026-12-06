import {
  Asset,
  Horizon,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { randomUUID } from "crypto";

import prisma from "src/lib/db";
import {
  AIRDROP_APP_FEE_PUBLIC_KEY,
  getAirdropAssetDefinition,
  type AirdropAssetCode,
} from "src/lib/airdrop/constants";
import {
  computeAirdropDistributions,
  roundXlm,
} from "src/lib/airdrop/eligibleUsers";
import type { AirdropConfigSnapshot } from "src/lib/airdrop/loadAirdropEligibleUsers";
import { buildAirdropLogPayload } from "src/lib/airdrop/logPayload";
import type {
  AirdropHistoryFees,
  AirdropUserRow,
} from "src/lib/airdrop/types";

export type AirdropFeesPayload = AirdropHistoryFees;

function resolveStellarAsset(assetCode: AirdropAssetCode): Asset {
  const def = getAirdropAssetDefinition(assetCode);
  if (!def.issuer) return Asset.native();
  return new Asset(def.code, def.issuer);
}

export type PrepareAirdropResult =
  | {
      ok: true;
      unsigned_xdr: string;
      network_passphrase: string;
      source_public_key: string;
      total_amount: number;
      users_involved: number;
      fees: AirdropFeesPayload;
    }
  | { ok: false; error: string };

export type SubmitAirdropResult =
  | {
      ok: true;
      transaction_hash: string;
      horizon_url: string;
      source_public_key: string;
      total_amount: number;
      users_involved: number;
      fees: AirdropFeesPayload;
      log_id: string;
    }
  | { ok: false; error: string; log_id?: string };

export function getAirdropHorizonConfig(): {
  url: string;
  passphrase: string;
} {
  // Debe coincidir con la red de la wallet Pollar que firma. Sin variable propia, se usa la de Pollar.
  const fallback =
    process.env.NEXT_PUBLIC_POLLAR_NETWORK?.trim().toLowerCase() === "testnet"
      ? "testnet"
      : "public";
  const network = (process.env.STELLAR_AIRDROP_NETWORK ?? fallback)
    .trim()
    .toLowerCase();
  if (network === "testnet") {
    return {
      url:
        process.env.STELLAR_HORIZON_URL?.trim() ||
        "https://horizon-testnet.stellar.org",
      passphrase: Networks.TESTNET,
    };
  }
  return {
    url:
      process.env.STELLAR_HORIZON_URL?.trim() || "https://horizon.stellar.org",
    passphrase: Networks.PUBLIC,
  };
}

function truncateError(message: string, max = 255): string {
  if (message.length <= max) return message;
  return `${message.slice(0, max - 1)}…`;
}

/** Prefer Horizon extras (result codes) over the generic title. */
export function formatHorizonError(err: unknown): {
  message: string;
  horizon: unknown | null;
} {
  // El SDK a veces deja el cuerpo de Horizon en `response.data` y a veces directo en `response`.
  const response =
    err && typeof err === "object" && "response" in err
      ? (err as { response?: unknown }).response
      : undefined;
  const data =
    (response && typeof response === "object" && "data" in response
      ? (response as { data?: unknown }).data
      : undefined) ??
    (response && typeof response === "object" && "title" in response
      ? response
      : undefined) ??
    (err && typeof err === "object" && "data" in err
      ? (err as { data?: unknown }).data
      : null);
  const status =
    response && typeof response === "object" && "status" in response
      ? (response as { status?: unknown }).status
      : undefined;
  if (status === 404 && !(data && typeof data === "object" && "extras" in data)) {
    const { passphrase } = getAirdropHorizonConfig();
    const net = passphrase === Networks.TESTNET ? "testnet" : "mainnet";
    return {
      message: `Una de las cuentas no existe en la red ${net} (Horizon 404). Revisa que tu wallet esté fondeada en esa red y que coincida con la red de Pollar.`,
      horizon: data ?? null,
    };
  }

  if (data && typeof data === "object") {
    const extras = (data as { extras?: Record<string, unknown> }).extras;
    const resultCodes = extras?.result_codes as
      | { transaction?: string; operations?: string[] }
      | undefined;
    const txCode = resultCodes?.transaction;
    const opCodes = resultCodes?.operations?.filter(Boolean).join(", ");
    const detail =
      typeof (data as { detail?: unknown }).detail === "string"
        ? (data as { detail: string }).detail
        : null;
    const title =
      typeof (data as { title?: unknown }).title === "string"
        ? (data as { title: string }).title
        : null;

    const hasNoTrust = resultCodes?.operations?.includes("op_no_trust");
    const noTrustHint = hasNoTrust
      ? "Una o más wallets destino no tienen trustline del activo (TONKI/USDC). Deben agregar el activo a su wallet antes de recibir."
      : null;

    const parts = [
      title,
      txCode ? `tx: ${txCode}` : null,
      opCodes ? `ops: ${opCodes}` : null,
      noTrustHint,
      detail,
    ].filter(Boolean);

    return {
      message: parts.join(" — ") || "Transacción rechazada por Horizon",
      horizon: data,
    };
  }

  const message =
    err instanceof Error ? err.message : "Error al enviar la transacción";
  return { message, horizon: null };
}

export async function writeAirdropLog(input: {
  configId: string;
  transactionHash: string | null;
  totalAmount: number;
  usersInvolved: number;
  success: boolean;
  errorMessage: string | null;
  responseJson: string | null;
}): Promise<string> {
  const log = await prisma.airdropLog.create({
    data: {
      log_id: randomUUID(),
      config_id: input.configId,
      transaction_hash: input.transactionHash,
      total_amount: input.totalAmount,
      users_involved: input.usersInvolved,
      success: input.success,
      error_message: input.errorMessage
        ? truncateError(input.errorMessage)
        : null,
      response_json: input.responseJson,
    },
    select: { log_id: true },
  });
  return log.log_id;
}

function validateUsersForSend(users: AirdropUserRow[]): string | null {
  if (users.length === 0) {
    return "No hay usuarios elegibles para el airdrop";
  }
  if (users.some((u) => !u.wallet_address?.trim())) {
    return "Hay usuarios elegibles sin wallet. Completa sus wallets antes de enviar.";
  }
  return null;
}

function shortWallet(wallet: string): string {
  if (wallet.length <= 16) return wallet;
  return `${wallet.slice(0, 6)}…${wallet.slice(-4)}`;
}

/** Issuer accounts can hold their own asset without a trustline. */
function accountCanReceiveAsset(
  account: Horizon.AccountResponse,
  asset: Asset
): boolean {
  if (asset.isNative()) return true;
  if (account.account_id === asset.getIssuer()) return true;
  return account.balances.some((balance) => {
    if (balance.asset_type === "native") return false;
    if (!("asset_code" in balance) || !("asset_issuer" in balance)) return false;
    return (
      balance.asset_code === asset.getCode() &&
      balance.asset_issuer === asset.getIssuer()
    );
  });
}

async function findMissingAssetTrustlines(params: {
  server: Horizon.Server;
  asset: Asset;
  destinations: Array<{ label: string; wallet: string }>;
}): Promise<string[]> {
  if (params.asset.isNative()) return [];

  const missing: string[] = [];
  for (const dest of params.destinations) {
    try {
      const account = await params.server.loadAccount(dest.wallet);
      if (!accountCanReceiveAsset(account, params.asset)) {
        missing.push(`${dest.label} (${shortWallet(dest.wallet)})`);
      }
    } catch {
      missing.push(
        `${dest.label} (${shortWallet(dest.wallet)}) — cuenta no encontrada`
      );
    }
  }
  return missing;
}

/**
 * Builds an unsigned payment transaction for the business's Pollar wallet to sign.
 * The source is the business's own wallet (`User.wallet_address`).
 */
export async function prepareAirdropTransaction(params: {
  sourcePublicKey: string;
  config: AirdropConfigSnapshot;
  users: AirdropUserRow[];
  asset: AirdropAssetCode;
}): Promise<PrepareAirdropResult> {
  const sourcePublicKey = params.sourcePublicKey.trim();
  if (!/^G[A-Z2-7]{55}$/.test(sourcePublicKey)) {
    return {
      ok: false,
      error:
        "Tu cuenta no tiene una wallet de Stellar válida. Inicia sesión con Pollar para tener una.",
    };
  }

  const userError = validateUsersForSend(params.users);
  if (userError) return { ok: false, error: userError };

  const { distributions, fees, totalToUsers } = computeAirdropDistributions(
    params.users,
    params.config.amount
  );

  if (distributions.length === 0) {
    return {
      ok: false,
      error: "No hay usuarios con wallet para recibir el airdrop",
    };
  }

  try {
    const { url: horizonUrl, passphrase } = getAirdropHorizonConfig();
    const server = new Horizon.Server(horizonUrl);
    const sourceAccount = await server.loadAccount(sourcePublicKey);
    const stellarAsset = resolveStellarAsset(params.asset);

    const destinations: Array<{ label: string; wallet: string }> = [];
    for (const row of distributions) {
      if (row.amount <= 0 || !row.wallet_address) continue;
      destinations.push({
        label: row.name?.trim() || "Usuario",
        wallet: row.wallet_address.trim(),
      });
    }
    if (
      fees.app_fee > 0 &&
      AIRDROP_APP_FEE_PUBLIC_KEY !== sourcePublicKey
    ) {
      destinations.push({
        label: "Wallet de fee de la app",
        wallet: AIRDROP_APP_FEE_PUBLIC_KEY,
      });
    }

    const missingTrust = await findMissingAssetTrustlines({
      server,
      asset: stellarAsset,
      destinations,
    });
    if (missingTrust.length > 0) {
      const assetCode = params.asset;
      return {
        ok: false,
        error: `No se puede enviar ${assetCode}: estas wallets no tienen trustline del activo (deben agregarlo a su wallet antes de recibir): ${missingTrust.join("; ")}`,
      };
    }

    const opCount =
      distributions.filter((d) => d.amount > 0).length +
      (fees.app_fee > 0 && AIRDROP_APP_FEE_PUBLIC_KEY !== sourcePublicKey
        ? 1
        : 0);

    const builder = new TransactionBuilder(sourceAccount, {
      fee: String(Math.max(100 * Math.max(opCount, 1), 100)),
      networkPassphrase: passphrase,
    });

    for (const row of distributions) {
      if (row.amount <= 0) continue;
      builder.addOperation(
        Operation.payment({
          destination: row.wallet_address!,
          asset: stellarAsset,
          amount: row.amount.toFixed(7),
        })
      );
    }

    if (
      fees.app_fee > 0 &&
      AIRDROP_APP_FEE_PUBLIC_KEY !== sourcePublicKey
    ) {
      builder.addOperation(
        Operation.payment({
          destination: AIRDROP_APP_FEE_PUBLIC_KEY,
          asset: stellarAsset,
          amount: fees.app_fee.toFixed(7),
        })
      );
    }

    const transaction = builder.setTimeout(180).build();

    return {
      ok: true,
      unsigned_xdr: transaction.toXDR(),
      network_passphrase: passphrase,
      source_public_key: sourcePublicKey,
      total_amount: roundXlm(totalToUsers),
      users_involved: distributions.length,
      fees: {
        user_pool: fees.user_pool,
        app_fee: fees.app_fee,
        stellar_reserve: fees.stellar_reserve,
        app_fee_destination: AIRDROP_APP_FEE_PUBLIC_KEY,
      },
    };
  } catch (err) {
    const { message } = formatHorizonError(err);
    return {
      ok: false,
      error: message || "No se pudo preparar la transacción",
    };
  }
}

/**
 * Confirms an airdrop that the business already signed and submitted with Pollar.
 * The client only reports the hash; everything is verified on Horizon: the tx exists,
 * succeeded, comes from the business wallet and only holds payments of the airdrop asset.
 * `retry` means Horizon has not indexed it yet.
 */
export async function confirmAirdropTransaction(params: {
  txHash: string;
  sourcePublicKey: string;
  config: AirdropConfigSnapshot;
  users: AirdropUserRow[];
  asset: AirdropAssetCode;
}): Promise<SubmitAirdropResult | { ok: false; retry: true }> {
  const { config, users, asset } = params;
  const txHash = params.txHash.toLowerCase();
  const { url: horizonUrl } = getAirdropHorizonConfig();
  const horizonLink = `${horizonUrl.replace(/\/$/, "")}/transactions/${txHash}`;
  const { distributions, fees } = computeAirdropDistributions(users, config.amount);
  const feesPayload: AirdropFeesPayload = {
    user_pool: fees.user_pool,
    app_fee: fees.app_fee,
    stellar_reserve: fees.stellar_reserve,
    app_fee_destination: AIRDROP_APP_FEE_PUBLIC_KEY,
  };

  const already = await prisma.airdropLog.findFirst({
    where: { transaction_hash: txHash, success: true },
    select: { log_id: true, total_amount: true, users_involved: true },
  });
  if (already) {
    return {
      ok: true,
      transaction_hash: txHash,
      horizon_url: horizonLink,
      source_public_key: params.sourcePublicKey,
      total_amount: already.total_amount,
      users_involved: already.users_involved,
      fees: feesPayload,
      log_id: already.log_id,
    };
  }

  const server = new Horizon.Server(horizonUrl);
  let record: Horizon.ServerApi.TransactionRecord;
  try {
    record = await server.transactions().transaction(txHash).call();
  } catch (err) {
    const status =
      err && typeof err === "object" && "response" in err
        ? (err as { response?: { status?: number } }).response?.status
        : undefined;
    if (status === 404) return { ok: false, retry: true };
    return { ok: false, error: "No se pudo consultar la red Stellar. Intenta de nuevo." };
  }

  const fail = async (message: string, total = 0, involved = 0) => {
    const logId = await writeAirdropLog({
      configId: config.config_id,
      transactionHash: record.hash ?? txHash,
      totalAmount: total,
      usersInvolved: involved,
      success: false,
      errorMessage: message,
      responseJson: null,
    }).catch(() => undefined);
    return { ok: false as const, error: message, log_id: logId };
  };

  if (!record.successful) return fail("La transacción fue rechazada por la red");
  if (record.source_account !== params.sourcePublicKey) {
    return fail("La transacción no sale de la wallet de tu negocio");
  }

  const ops = await server.operations().forTransaction(txHash).limit(200).call();
  const stellarAsset = resolveStellarAsset(asset);
  const allowed = new Set<string>([
    ...users.map((u) => u.wallet_address?.trim() ?? ""),
    AIRDROP_APP_FEE_PUBLIC_KEY,
  ]);
  let toUsers = 0;
  let recipients = 0;
  for (const op of ops.records) {
    if (op.type !== "payment") return fail("La transacción contiene operaciones ajenas al airdrop");
    const pay = op as unknown as {
      to: string;
      amount: string;
      asset_type: string;
      asset_code?: string;
      asset_issuer?: string;
    };
    const sameAsset = stellarAsset.isNative()
      ? pay.asset_type === "native"
      : pay.asset_code === stellarAsset.getCode() &&
        pay.asset_issuer === stellarAsset.getIssuer();
    if (!sameAsset || !allowed.has(pay.to)) {
      return fail("La transacción no coincide con el airdrop preparado");
    }
    if (pay.to !== AIRDROP_APP_FEE_PUBLIC_KEY) {
      toUsers += Number(pay.amount);
      recipients += 1;
    }
  }

  const total = roundXlm(toUsers);
  const logId = await writeAirdropLog({
    configId: config.config_id,
    transactionHash: txHash,
    totalAmount: total,
    usersInvolved: recipients,
    success: true,
    errorMessage: null,
    responseJson: buildAirdropLogPayload({
      config,
      distributions,
      fees: feesPayload,
      asset,
      horizon: { hash: txHash, successful: true, ledger: record.ledger_attr },
    }),
  }).catch(() => txHash);

  return {
    ok: true,
    transaction_hash: txHash,
    horizon_url: horizonLink,
    source_public_key: params.sourcePublicKey,
    total_amount: total,
    users_involved: recipients,
    fees: feesPayload,
    log_id: logId,
  };
}
