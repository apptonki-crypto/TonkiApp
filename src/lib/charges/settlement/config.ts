import { randomBytes } from "crypto";

import { readPollarNetwork, type PollarNetwork } from "src/lib/auth/pollarPublicConfig";

export const PAY_STATUS_AWAITING = "awaiting";
export const PAY_STATUS_CONFIRMED = "confirmed";

export const STELLAR_ACCOUNT_PATTERN = /^G[A-Z2-7]{55}$/;
export const TX_HASH_PATTERN = /^[a-fA-F0-9]{64}$/;

export type SettlementAsset =
  | { type: "native" }
  | {
      type: "credit_alphanum4" | "credit_alphanum12";
      code: string;
      issuer: string;
    };

const HORIZON_URLS: Record<PollarNetwork, string> = {
  testnet: "https://horizon-testnet.stellar.org",
  mainnet: "https://horizon.stellar.org",
};

/**
 * `PAYMENT_ASSET` is `native` (XLM, default) or `CODE:ISSUER`.
 * The server decides the asset; the browser only receives the locked intent.
 */
export function parseSettlementAsset(raw: string | undefined): SettlementAsset {
  const value = raw?.trim();
  if (!value || value.toLowerCase() === "native" || value.toUpperCase() === "XLM") {
    return { type: "native" };
  }
  const [code, issuer, ...rest] = value.split(":");
  if (
    rest.length > 0 ||
    !code ||
    !issuer ||
    !/^[A-Za-z0-9]{1,12}$/.test(code) ||
    !STELLAR_ACCOUNT_PATTERN.test(issuer)
  ) {
    throw new Error("PAYMENT_ASSET debe ser native o CODE:ISSUER");
  }
  return {
    type: code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    code,
    issuer,
  };
}

export function settlementAssetCode(asset: SettlementAsset): string {
  return asset.type === "native" ? "XLM" : asset.code;
}

/**
 * Activos con los que se puede pagar. `PAYMENT_ASSETS` es una lista separada por comas
 * (`native,USDC:ISSUER`); el primero es el predeterminado. Sin ella, `PAYMENT_ASSET`.
 * Cada código aparece una sola vez: el cliente elige por código.
 */
export function readSettlementAssets(env: NodeJS.ProcessEnv = process.env): SettlementAsset[] {
  const list = env.PAYMENT_ASSETS?.trim();
  const raw = list ? list.split(",").map((s) => s.trim()).filter(Boolean) : [env.PAYMENT_ASSET];
  const assets: SettlementAsset[] = [];
  for (const item of raw) {
    const asset = parseSettlementAsset(item);
    const code = settlementAssetCode(asset).toUpperCase();
    if (assets.some((a) => settlementAssetCode(a).toUpperCase() === code)) {
      throw new Error(`PAYMENT_ASSETS repite el código ${code}`);
    }
    assets.push(asset);
  }
  return assets.length ? assets : [{ type: "native" }];
}

/** Activo predeterminado (el primero de la lista). */
export function readSettlementAsset(env: NodeJS.ProcessEnv = process.env): SettlementAsset {
  return readSettlementAssets(env)[0];
}

export function readSettlementAssetCodes(env: NodeJS.ProcessEnv = process.env): string[] {
  return readSettlementAssets(env).map(settlementAssetCode);
}

/**
 * Activo que pidió el pagador por código (`XLM`, `USDC`). Sin código, el predeterminado.
 * `null` si el código no está habilitado.
 */
export function pickSettlementAsset(
  code: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): SettlementAsset | null {
  const assets = readSettlementAssets(env);
  const wanted = code?.trim().toUpperCase();
  if (!wanted) return assets[0];
  return assets.find((a) => settlementAssetCode(a).toUpperCase() === wanted) ?? null;
}

export function sameSettlementAsset(a: SettlementAsset, b: SettlementAsset): boolean {
  if (a.type === "native" || b.type === "native") return a.type === b.type;
  return a.code === b.code && a.issuer === b.issuer;
}

export const PAY_ASSET_UNAVAILABLE = "Ese medio de pago no está disponible.";

export function readSettlementNetwork(): PollarNetwork {
  return readPollarNetwork();
}

export function readHorizonUrl(network = readSettlementNetwork()): string {
  const override = process.env.HORIZON_URL?.trim();
  return (override || HORIZON_URLS[network]).replace(/\/+$/, "");
}

export const PAYMENT_MEMO_PREFIX = "tonki-";

/** Text memo, 22 bytes. Stellar allows 28. Links the transfer to one charge. */
export function createPaymentMemo(): string {
  return `${PAYMENT_MEMO_PREFIX}${randomBytes(8).toString("hex")}`;
}
