/** Static airdrop fee / emitter wallets (admin-configured policy). */
export const AIRDROP_EMISOR_PUBLIC_KEY: string =
  "GB6GI6BSNQ6MXYT6YNM6GWZKQNPMILPE7GIQ2FWDCVM2RPU6Z3XO4DPT";

/** Destination for the 1% app fee. */
export const AIRDROP_APP_FEE_PUBLIC_KEY: string =
  "GDAWEZNX2GQFFYDNGBSQQXUNF3LGRBVR6YPZFUR2AERDMT4G24SC7KK2";

/** Share of configured amount paid to eligible users (split by tonkis). */
export const AIRDROP_USER_POOL_RATIO = 0.98;

/** Share retained for Stellar network fees (not paid as a payment op). */
export const AIRDROP_STELLAR_RESERVE_RATIO = 0.01;

/** Share paid to the app fee wallet. */
export const AIRDROP_APP_FEE_RATIO = 0.01;

/** Supported payout assets (dropdown order). */
export const AIRDROP_ASSET_CODES = ["TONKI", "XLM", "USDC"] as const;
export type AirdropAssetCode = (typeof AIRDROP_ASSET_CODES)[number];
export const AIRDROP_DEFAULT_ASSET: AirdropAssetCode = "TONKI";

export function normalizeAirdropAssetCode(value: unknown): AirdropAssetCode {
  if (value === "TONKI" || value === "XLM" || value === "USDC") return value;
  return AIRDROP_DEFAULT_ASSET;
}

/** Circle USDC on Stellar Public Network. */
const USDC_ISSUER_PUBLIC =
  "GA5ZSEJYB37JRC5RJONSTNDBDXKXKVDOOUEFLZXA7GIQQSHATGDFKJ5L";

/**
 * Real TONKI issuer on public network (same account as app fee wallet).
 * Confirmed via Horizon / stellar.expert — not the emitter wallet.
 */
export const AIRDROP_TONKI_ISSUER_PUBLIC_KEY: string =
  AIRDROP_APP_FEE_PUBLIC_KEY;

export type AirdropAssetDefinition = {
  code: AirdropAssetCode;
  /** null = native XLM */
  issuer: string | null;
  label: string;
};

function readIssuer(envKey: string, fallback: string): string {
  const value = process.env[envKey]?.trim();
  return value && value.length > 0 ? value : fallback;
}

export function getAirdropAssetDefinition(
  code: AirdropAssetCode
): AirdropAssetDefinition {
  switch (code) {
    case "XLM":
      return { code: "XLM", issuer: null, label: "XLM (nativo)" };
    case "USDC":
      return {
        code: "USDC",
        issuer: readIssuer("STELLAR_USDC_ISSUER", USDC_ISSUER_PUBLIC),
        label: "USDC",
      };
    case "TONKI":
    default:
      return {
        code: "TONKI",
        issuer: readIssuer(
          "STELLAR_TONKI_ISSUER",
          AIRDROP_TONKI_ISSUER_PUBLIC_KEY
        ),
        label: "TONKI",
      };
  }
}

/** Con qué se reparte el fondo entre los elegibles. */
export const AIRDROP_CRITERIA = ["tonkis", "visits", "spent"] as const;
export type AirdropCriteria = (typeof AIRDROP_CRITERIA)[number];
export const AIRDROP_CRITERIA_LABELS: Record<AirdropCriteria, string> = {
  tonkis: "Tonkis acumulados",
  visits: "Visitas al negocio",
  spent: "Consumo en pesos",
};

export function normalizeAirdropCriteria(value: unknown): AirdropCriteria {
  return value === "visits" || value === "spent" ? value : "tonkis";
}

/** `all` = cualquier cliente con Tonkis; `hive` = solo quien ya tiene el negocio en su colmena. */
export const AIRDROP_AUDIENCES = ["all", "hive"] as const;
export type AirdropAudience = (typeof AIRDROP_AUDIENCES)[number];
export const AIRDROP_AUDIENCE_LABELS: Record<AirdropAudience, string> = {
  all: "Todos los clientes con Tonkis",
  hive: "Solo quienes tienen mi negocio en su colmena",
};

export function normalizeAirdropAudience(value: unknown): AirdropAudience {
  return value === "hive" ? "hive" : "all";
}
