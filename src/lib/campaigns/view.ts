import type { Prisma } from "src/generated/prisma/client";
import { AD_BOOKING_CONFIRMED } from "src/lib/ads/config";
import { effectiveBookingStatus } from "src/lib/ads/view";
import { LEDGER_CONFIRMED, LEDGER_DEPOSIT } from "src/lib/campaigns/config";

export const campaignSelect = {
  campaign_id: true,
  establishment_id: true,
  name: true,
  budget_amount: true,
  asset_code: true,
  asset_issuer: true,
  network: true,
  start_day: true,
  end_day: true,
  criteria: true,
  max_winners: true,
  min_qualified_visits: true,
  merchant_wallet: true,
  status: true,
  idempotency_key: true,
  created_at: true,
  establishment: { select: { name: true } },
  ledger_entries: {
    where: { kind: LEDGER_DEPOSIT, status: LEDGER_CONFIRMED },
    select: { amount: true, asset_code: true, asset_issuer: true },
  },
  blocked_reason: true,
  reconciliation: {
    select: {
      principal: true,
      fees: true,
      realized_yield: true,
      expected_amount: true,
      actual_amount: true,
      shortfall: true,
      net_yield: true,
      has_pending_withdraw: true,
      status: true,
      reason: true,
      computed_at: true,
    },
  },
  ad_bookings: {
    select: {
      booking_id: true,
      start_day: true,
      end_day: true,
      amount: true,
      pay_asset_code: true,
      status: true,
      hold_expires_at: true,
    },
    orderBy: { created_at: "asc" },
  },
} as const;

export type CampaignRow = Prisma.CampaignGetPayload<{ select: typeof campaignSelect }>;

export type CampaignView = {
  campaign_id: string;
  name: string;
  status: string;
  establishment: { establishment_id: string; name: string };
  start_day: string;
  end_day: string;
  rules: { criteria: string; max_winners: number; min_qualified_visits: number; merchant_wallet: string };
  /**
   * Dos cuentas separadas que nunca se suman:
   * - `rewards`: bucket de recompensas en USDC (emisor fijo). Solo los depósitos confirmados de
   *   ese mismo activo cuentan como fondeo.
   * - `ad_fees`: cuotas de anuncios comprados con el campaign; se pagan aparte a Tonki.
   */
  funding: {
    rewards: {
      budget: string;
      deposited: string;
      missing: string;
      asset_code: string;
      asset_issuer: string;
      network: string;
    };
    ad_fees: { booking_id: string; start_day: string; end_day: string; amount: string; asset_code: string; status: string }[];
  };
  /** Motivo si quedó `blocked` (faltante o retiro pendiente, entre otros). */
  blocked_reason: string | null;
  /** Resultado de la última conciliación; nulo si aún no se concilia. */
  reconciliation: {
    principal: string;
    fees: string;
    realized_yield: string;
    expected_amount: string;
    actual_amount: string;
    shortfall: string;
    net_yield: string;
    has_pending_withdraw: boolean;
    status: string;
    reason: string | null;
    computed_at: string;
  } | null;
  created_at: string;
};

export function toCampaignView(row: CampaignRow, now: Date): CampaignView {
  const deposited = row.ledger_entries
    .filter((e) => e.asset_code === row.asset_code && e.asset_issuer === row.asset_issuer)
    .reduce((sum, e) => sum.add(e.amount), row.budget_amount.mul(0));
  const missing = row.budget_amount.sub(deposited);
  return {
    campaign_id: row.campaign_id,
    name: row.name,
    status: row.status,
    establishment: { establishment_id: row.establishment_id, name: row.establishment.name },
    start_day: row.start_day,
    end_day: row.end_day,
    rules: {
      criteria: row.criteria,
      max_winners: row.max_winners,
      min_qualified_visits: row.min_qualified_visits,
      merchant_wallet: row.merchant_wallet,
    },
    funding: {
      rewards: {
        budget: row.budget_amount.toFixed(7),
        deposited: deposited.toFixed(7),
        missing: (missing.isNegative() ? missing.mul(0) : missing).toFixed(7),
        asset_code: row.asset_code,
        asset_issuer: row.asset_issuer,
        network: row.network,
      },
      ad_fees: row.ad_bookings.map((b) => ({
        booking_id: b.booking_id,
        start_day: b.start_day,
        end_day: b.end_day,
        amount: b.amount.toFixed(7),
        asset_code: b.pay_asset_code ?? "XLM",
        status: b.status === AD_BOOKING_CONFIRMED ? b.status : effectiveBookingStatus(b, now),
      })),
    },
    blocked_reason: row.blocked_reason,
    reconciliation: row.reconciliation
      ? {
          principal: row.reconciliation.principal.toFixed(7),
          fees: row.reconciliation.fees.toFixed(7),
          realized_yield: row.reconciliation.realized_yield.toFixed(7),
          expected_amount: row.reconciliation.expected_amount.toFixed(7),
          actual_amount: row.reconciliation.actual_amount.toFixed(7),
          shortfall: row.reconciliation.shortfall.toFixed(7),
          net_yield: row.reconciliation.net_yield.toFixed(7),
          has_pending_withdraw: row.reconciliation.has_pending_withdraw,
          status: row.reconciliation.status,
          reason: row.reconciliation.reason,
          computed_at: row.reconciliation.computed_at.toISOString(),
        }
      : null,
    created_at: row.created_at.toISOString(),
  };
}
