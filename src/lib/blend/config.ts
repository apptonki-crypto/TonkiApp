/**
 * Configuración de Blend (lending pool sobre Soroban) para el bucket de recompensas.
 *
 * Los valores por defecto son los de testnet verificados on-chain el 2026-12-21
 * (ver docs/BLEND_TESTNET_GO_NOGO.md). La testnet de Stellar se reinicia de vez en cuando
 * y Blend vuelve a desplegar con IDs nuevos, así que cada valor se puede sustituir por env
 * sin tocar código.
 */
import { Networks } from "@stellar/stellar-sdk";

export type BlendConfig = {
  networkPassphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  /** Contrato del lending pool (TestnetV2 en testnet). */
  poolId: string;
  /** Contrato SAC del USDC que acepta el pool. */
  usdcContractId: string;
  /** Emisor clásico de ese USDC. En testnet NO es el USDC de Circle. */
  usdcIssuer: string;
  backstopId: string;
  /** Faucet de Blend (solo testnet): devuelve un sobre XDR que la cuenta firma y envía. */
  faucetUrl: string | null;
};

export const BLEND_TESTNET_DEFAULTS: BlendConfig = {
  networkPassphrase: Networks.TESTNET,
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  poolId: "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF",
  usdcContractId: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
  usdcIssuer: "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56",
  backstopId: "CBDVWXT433PRVTUNM56C3JREF3HIZHRBA64NB2C3B2UNCKIS65ZYCLZA",
  faucetUrl: "https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com",
};

type Env = Record<string, string | undefined>;

const read = (env: Env, key: string): string | undefined => {
  const v = env[key]?.trim();
  return v ? v : undefined;
};

/** Lee la config de Blend. Hoy solo hay defaults de testnet; mainnet exige definir todo por env. */
export function readBlendConfig(env: Env = process.env): BlendConfig {
  const d = BLEND_TESTNET_DEFAULTS;
  return {
    networkPassphrase: read(env, "BLEND_NETWORK_PASSPHRASE") ?? d.networkPassphrase,
    rpcUrl: read(env, "BLEND_RPC_URL") ?? d.rpcUrl,
    horizonUrl: read(env, "BLEND_HORIZON_URL") ?? d.horizonUrl,
    poolId: read(env, "BLEND_POOL_ID") ?? d.poolId,
    usdcContractId: read(env, "BLEND_USDC_CONTRACT_ID") ?? d.usdcContractId,
    usdcIssuer: read(env, "BLEND_USDC_ISSUER") ?? d.usdcIssuer,
    backstopId: read(env, "BLEND_BACKSTOP_ID") ?? d.backstopId,
    faucetUrl: read(env, "BLEND_FAUCET_URL") ?? d.faucetUrl,
  };
}

/** `USDC:ISSUER`, el formato que usa CAMPAIGN_ASSET. */
export function blendCampaignAsset(config: BlendConfig): string {
  return `USDC:${config.usdcIssuer}`;
}
