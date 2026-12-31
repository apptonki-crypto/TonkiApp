import type { Prisma } from "src/generated/prisma/client";
import { todayKey } from "src/lib/ads/days";
import { computeReconciliation } from "src/lib/campaigns/reconcile-math";
import prisma from "src/lib/db";

/** Estados que ya pasaron la conciliación hacia adelante: no se vuelve a conciliar. */
export const RECONCILE_CLOSED_STATUSES = ["pending_approval", "approved", "paid", "cancelled"] as const;
/** Estados sin fondeo confirmado: todavía no hay nada que conciliar. */
export const RECONCILE_UNFUNDED_STATUSES = ["draft", "awaiting_funding"] as const;
/** Estados que el cron busca para conciliar tras su `end_day`. */
export const RECONCILE_PENDING_STATUSES = ["active", "closed"] as const;
const LIST_LIMIT = 200;

export type ReconciliationView = {
  principal: string;
  fees: string;
  realized_yield: string;
  expected_amount: string;
  actual_amount: string;
  shortfall: string;
  net_yield: string;
  has_pending_withdraw: boolean;
  status: "ok" | "blocked";
  reason: string | null;
  computed_at: string;
};

type ReconciliationRow = {
  principal: Prisma.Decimal;
  fees: Prisma.Decimal;
  realized_yield: Prisma.Decimal;
  expected_amount: Prisma.Decimal;
  actual_amount: Prisma.Decimal;
  shortfall: Prisma.Decimal;
  net_yield: Prisma.Decimal;
  has_pending_withdraw: boolean;
  status: string;
  reason: string | null;
  computed_at: Date;
};

export function toReconciliationView(row: ReconciliationRow): ReconciliationView {
  return {
    principal: row.principal.toFixed(7),
    fees: row.fees.toFixed(7),
    realized_yield: row.realized_yield.toFixed(7),
    expected_amount: row.expected_amount.toFixed(7),
    actual_amount: row.actual_amount.toFixed(7),
    shortfall: row.shortfall.toFixed(7),
    net_yield: row.net_yield.toFixed(7),
    has_pending_withdraw: row.has_pending_withdraw,
    status: row.status === "ok" ? "ok" : "blocked",
    reason: row.reason,
    computed_at: row.computed_at.toISOString(),
  };
}

export type ReconcileResult =
  | { ok: true; campaign_status: string; reconciliation: ReconciliationView }
  | { ok: false; status: number; error: string };

const fail = (status: number, error: string): ReconcileResult => ({ ok: false, status, error });

/**
 * Concilia un campaign terminado contra su ledger y deja `reconciled` o `blocked`.
 * Corre en una transacción con `FOR UPDATE` sobre el campaign: dos conciliaciones a la vez
 * se forman en fila. Re-conciliar es idempotente (mismo resultado si el ledger no cambió) y
 * permite recuperar un campaign `blocked`. Con `adminId`, solo concilia campaigns de ese negocio.
 */
export async function reconcileCampaign(
  campaignId: string,
  opts: { now?: Date; adminId?: string } = {}
): Promise<ReconcileResult> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(async (tx): Promise<ReconcileResult> => {
    await tx.$queryRaw`SELECT campaign_id FROM Campaign WHERE campaign_id = ${campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findUnique({
      where: { campaign_id: campaignId },
      select: {
        campaign_id: true,
        admin_id: true,
        status: true,
        end_day: true,
        asset_code: true,
        asset_issuer: true,
        closed_at: true,
      },
    });
    if (!campaign || (opts.adminId && campaign.admin_id !== opts.adminId)) {
      return fail(404, "Ese campaign no existe.");
    }
    if ((RECONCILE_CLOSED_STATUSES as readonly string[]).includes(campaign.status)) {
      return fail(409, `Ya no se puede conciliar: el campaign está ${campaign.status}.`);
    }
    if ((RECONCILE_UNFUNDED_STATUSES as readonly string[]).includes(campaign.status)) {
      return fail(409, "El campaign todavía no se fondea.");
    }
    if (todayKey(now) <= campaign.end_day) {
      return fail(409, `El campaign termina el ${campaign.end_day}; se concilia después.`);
    }

    const entries = await tx.campaignLedgerEntry.findMany({
      where: { campaign_id: campaignId },
      select: { kind: true, amount: true, asset_code: true, asset_issuer: true, status: true },
    });
    const outcome = computeReconciliation({
      asset_code: campaign.asset_code,
      asset_issuer: campaign.asset_issuer,
      entries,
    });

    const data = {
      principal: outcome.principal,
      fees: outcome.fees,
      realized_yield: outcome.realized_yield,
      expected_amount: outcome.expected_amount,
      actual_amount: outcome.actual_amount,
      shortfall: outcome.shortfall,
      net_yield: outcome.net_yield,
      has_pending_withdraw: outcome.has_pending_withdraw,
      status: outcome.status,
      reason: outcome.reason,
      computed_at: now,
    };
    const saved = await tx.campaignReconciliation.upsert({
      where: { campaign_id: campaignId },
      create: { campaign_id: campaignId, ...data },
      update: data,
    });

    const ok = outcome.status === "ok";
    const campaignStatus = ok ? "reconciled" : "blocked";
    await tx.campaign.update({
      where: { campaign_id: campaignId },
      data: {
        status: campaignStatus,
        blocked_reason: ok ? null : outcome.reason,
        closed_at: campaign.closed_at ?? now,
      },
    });

    return {
      ok: true,
      campaign_status: campaignStatus,
      reconciliation: toReconciliationView(saved),
    };
  });
}

/**
 * Ids de campaigns que ya pasaron su `end_day` y siguen sin conciliar (los más viejos primero).
 * Omite los que tienen dinero en Blend sin retirar: el job de Blend los concilia tras el withdraw
 * (si se conciliaran antes, el dinero aún no está y quedarían `blocked` sin razón).
 */
export async function listCampaignsToReconcile(now: Date = new Date()): Promise<string[]> {
  const rows = await prisma.campaign.findMany({
    where: {
      status: { in: [...RECONCILE_PENDING_STATUSES] },
      end_day: { lt: todayKey(now) },
      OR: [
        { ledger_entries: { none: { kind: "supply", status: { in: ["pending", "confirmed"] } } } },
        { ledger_entries: { some: { kind: "withdraw", status: "confirmed" } } },
      ],
    },
    orderBy: { end_day: "asc" },
    take: LIST_LIMIT,
    select: { campaign_id: true },
  });
  return rows.map((r) => r.campaign_id);
}
