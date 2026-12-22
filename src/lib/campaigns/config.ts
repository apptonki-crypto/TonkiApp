import { parseSettlementAsset, readSettlementAssets, type SettlementAsset } from "src/lib/charges/settlement/config";

/** Estados (Campaign.status). Al crearse queda `awaiting_funding`: reglas completas, falta depositar. */
export const CAMPAIGN_DRAFT = "draft";
export const CAMPAIGN_AWAITING_FUNDING = "awaiting_funding";
export const CAMPAIGN_ACTIVE = "active";

/** Cómo se elige a los ganadores (mismo criterio que el airdrop). */
export const CAMPAIGN_CRITERIA = ["visits", "tonkis", "spent"] as const;

export const CAMPAIGN_MAX_DAYS = 90;
export const CAMPAIGN_MAX_START_AHEAD_DAYS = 90;
export const CAMPAIGN_MAX_WINNERS = 1000;
export const CAMPAIGN_MIN_BUDGET = "1";
export const CAMPAIGN_MAX_BUDGET = "1000000";
/** Lo mínimo que puede tocarle a cada ganador si todos califican. */
export const CAMPAIGN_MIN_PER_WINNER = "0.01";

/** Movimientos del ledger que cuentan como fondeo del bucket de recompensas. */
export const LEDGER_DEPOSIT = "deposit";
export const LEDGER_CONFIRMED = "confirmed";

export const CAMPAIGNS_UNAVAILABLE = "Los campaigns no están disponibles por ahora.";

export type CampaignAsset = { code: string; issuer: string };

/**
 * Activo del bucket de recompensas: `CAMPAIGN_ASSET` (`USDC:ISSUER`) o, si falta, el primer
 * activo no nativo de `PAYMENT_ASSETS`. Siempre con emisor: un USDC de otro emisor no es el
 * mismo dinero. Nulo si no hay ninguno configurado (los campaigns no se pueden crear).
 */
export function readCampaignAsset(env: NodeJS.ProcessEnv = process.env): CampaignAsset | null {
  const toAsset = (a: SettlementAsset) => (a.type === "native" ? null : { code: a.code, issuer: a.issuer });
  try {
    if (env.CAMPAIGN_ASSET?.trim()) return toAsset(parseSettlementAsset(env.CAMPAIGN_ASSET));
    for (const a of readSettlementAssets(env)) {
      const asset = toAsset(a);
      if (asset) return asset;
    }
  } catch {
    return null;
  }
  return null;
}
