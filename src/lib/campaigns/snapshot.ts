import { Prisma } from "src/generated/prisma/client";
import { todayKey } from "src/lib/ads/days";
import { assertCampaignPayable } from "src/lib/campaigns/payable";
import { buildSnapshot, campaignVisitStats, snapshotEntriesHash, type CampaignCharge, type FrozenEntry } from "src/lib/campaigns/snapshot-math";
import { CHARGE_STATUS_CREDITED } from "src/lib/charges/constants";
import prisma from "src/lib/db";

const DAY_MS = 24 * 60 * 60 * 1000;

export type SnapshotView = {
  snapshot_id: string;
  status: string;
  frozen_at: string;
  total_customers_amount: string;
  merchant_amount: string;
  entries_hash: string;
  approved_at: string | null;
  entries: {
    rank: number;
    user_id: string;
    name: string;
    wallet_address: string;
    qualified_visits: number;
    tonkis: number;
    spent: string;
    score: string;
    amount: string;
  }[];
};

export type SnapshotResult =
  | { ok: true; created: boolean; snapshot: SnapshotView }
  | { ok: false; status: number; error: string };

const fail = (status: number, error: string): SnapshotResult => ({ ok: false, status, error });
const NOT_FOUND = "Ese campaign no existe.";

type SnapshotDb = Pick<Prisma.TransactionClient, "campaignSnapshot">;

/** Snapshot con entries (y nombre del cliente) ordenadas por rank. */
async function loadSnapshot(db: SnapshotDb, campaignId: string) {
  return db.campaignSnapshot.findUnique({
    where: { campaign_id: campaignId },
    include: {
      entries: { orderBy: { rank: "asc" }, include: { user: { select: { name: true } } } },
    },
  });
}

type LoadedSnapshot = NonNullable<Awaited<ReturnType<typeof loadSnapshot>>>;

function toView(s: LoadedSnapshot): SnapshotView {
  return {
    snapshot_id: s.snapshot_id,
    status: s.status,
    frozen_at: s.frozen_at.toISOString(),
    total_customers_amount: s.total_customers_amount.toFixed(7),
    merchant_amount: s.merchant_amount.toFixed(7),
    entries_hash: s.entries_hash,
    approved_at: s.approved_at ? s.approved_at.toISOString() : null,
    entries: s.entries.map((e) => ({
      rank: e.rank,
      user_id: e.user_id,
      name: e.user?.name ?? "",
      wallet_address: e.wallet_address,
      qualified_visits: e.qualified_visits,
      tonkis: e.tonkis,
      spent: e.spent.toFixed(2),
      score: e.score.toFixed(7),
      amount: e.amount.toFixed(7),
    })),
  };
}

/** Hash recalculado de las entries guardadas (en orden de rank). */
export function hashStoredEntries(entries: LoadedSnapshot["entries"] | FrozenEntry[]): string {
  return snapshotEntriesHash(
    entries.map((e) => ({
      user_id: e.user_id,
      wallet_address: e.wallet_address,
      qualified_visits: e.qualified_visits,
      tonkis: e.tonkis,
      spent: e.spent,
      score: e.score,
      rank: e.rank,
      amount: e.amount,
    }))
  );
}

/**
 * Congela los elegibles de un campaign ya conciliado y terminado. Una vez creado el snapshot
 * nunca se recalcula: repetir la llamada lo devuelve tal cual (idempotente). No se puede cerrar
 * antes del fin ni con la conciliación bloqueada.
 */
export async function freezeCampaignSnapshot(
  campaignId: string,
  opts: { adminId: string; now?: Date }
): Promise<SnapshotResult> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(async (tx): Promise<SnapshotResult> => {
    await tx.$queryRaw`SELECT campaign_id FROM Campaign WHERE campaign_id = ${campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findUnique({
      where: { campaign_id: campaignId },
      select: {
        campaign_id: true,
        admin_id: true,
        establishment_id: true,
        status: true,
        start_day: true,
        end_day: true,
        criteria: true,
        max_winners: true,
        min_qualified_visits: true,
        blocked_reason: true,
        reconciliation: { select: { status: true, principal: true, net_yield: true, reason: true } },
      },
    });
    if (!campaign || campaign.admin_id !== opts.adminId) return fail(404, NOT_FOUND);

    // Congelado: se devuelve igual, sin recalcular.
    const existing = await loadSnapshot(tx, campaignId);
    if (existing) return { ok: true, created: false, snapshot: toView(existing) };

    if (todayKey(now) <= campaign.end_day) {
      return fail(409, `El campaign termina el ${campaign.end_day}; no se puede cerrar antes.`);
    }
    const rec = campaign.reconciliation;
    if (campaign.status !== "reconciled" || !rec || rec.status !== "ok") {
      const motivo =
        campaign.status === "blocked" ? (campaign.blocked_reason ?? rec?.reason ?? null) : (rec?.status === "blocked" ? rec.reason : null);
      return fail(409, motivo ? `Primero concilia el campaign sin bloqueos: ${motivo}` : "Primero concilia el campaign sin bloqueos.");
    }

    // Ventana amplia (un día antes y dos después, UTC); el filtro exacto por día CDMX lo hace campaignVisitStats.
    const from = new Date(Date.parse(`${campaign.start_day}T00:00:00Z`) - DAY_MS);
    const to = new Date(Date.parse(`${campaign.end_day}T00:00:00Z`) + 2 * DAY_MS);
    const rows = await tx.charge.findMany({
      where: {
        establishment_id: campaign.establishment_id,
        status: CHARGE_STATUS_CREDITED,
        claimed_by_user_id: { not: null },
        // La visita cuenta en `pay_confirmed_at` (o `updated_at` si no hay): filtra por esa misma
        // fecha, para no perder un cargo confirmado en el campaign y editado después.
        OR: [
          { pay_confirmed_at: { gte: from, lte: to } },
          { pay_confirmed_at: null, updated_at: { gte: from, lte: to } },
        ],
      },
      select: {
        claimed_by_user_id: true,
        establishment_id: true,
        amount: true,
        pay_confirmed_at: true,
        updated_at: true,
        reward: { select: { points: true } },
      },
    });
    const charges: CampaignCharge[] = rows.flatMap((r) =>
      r.claimed_by_user_id
        ? [
            {
              user_id: r.claimed_by_user_id,
              establishment_id: r.establishment_id,
              amount: r.amount,
              points: r.reward?.points ?? 0,
              credited_at: r.pay_confirmed_at ?? r.updated_at,
            },
          ]
        : []
    );
    const stats = campaignVisitStats(charges, {
      establishmentId: campaign.establishment_id,
      startDay: campaign.start_day,
      endDay: campaign.end_day,
    });
    const customers = await tx.user.findMany({
      where: { user_id: { in: stats.map((s) => s.user_id) }, type: "user", status: "active" },
      select: { user_id: true, name: true, wallet_address: true },
    });
    const built = buildSnapshot({
      stats,
      customers: customers.map((c) => ({ user_id: c.user_id, wallet_address: c.wallet_address })),
      criteria: campaign.criteria as "tonkis" | "visits" | "spent",
      maxWinners: campaign.max_winners,
      minQualifiedVisits: campaign.min_qualified_visits,
      principal: rec.principal,
      netYield: rec.net_yield,
    });

    await tx.campaignSnapshot.create({
      data: {
        campaign_id: campaignId,
        status: "pending_approval",
        frozen_at: now,
        total_customers_amount: built.total_customers_amount,
        merchant_amount: built.merchant_amount,
        entries_hash: built.entries_hash,
        entries: {
          create: built.entries.map((e) => ({
            user_id: e.user_id,
            wallet_address: e.wallet_address,
            qualified_visits: e.qualified_visits,
            tonkis: e.tonkis,
            spent: e.spent,
            score: e.score,
            rank: e.rank,
            amount: e.amount,
          })),
        },
      },
    });
    await tx.campaign.update({ where: { campaign_id: campaignId }, data: { status: "pending_approval" } });

    const saved = await loadSnapshot(tx, campaignId);
    if (!saved) return fail(409, "No se pudo congelar el snapshot.");
    return { ok: true, created: true, snapshot: toView(saved) };
  });
}

/** Lee el snapshot del campaign de ese admin. 404 si el campaign no es suyo o aún no hay snapshot. */
export async function getCampaignSnapshot(campaignId: string, adminId: string): Promise<SnapshotResult> {
  const campaign = await prisma.campaign.findUnique({
    where: { campaign_id: campaignId },
    select: { admin_id: true },
  });
  if (!campaign || campaign.admin_id !== adminId) return fail(404, NOT_FOUND);
  const snap = await loadSnapshot(prisma, campaignId);
  if (!snap) return fail(404, "Todavía no se congelan los elegibles.");
  return { ok: true, created: false, snapshot: toView(snap) };
}

/**
 * Aprueba exactamente el snapshot que el comercio vio (`entriesHash`). Solo el admin dueño.
 * Decisión: `assertCampaignPayable` usa el prisma global, así que se llama DENTRO de la
 * transacción pero solo lecturas de filas ya confirmadas (la fila del campaign está bloqueada
 * por nosotros, nadie la cambia); no toma locks, así que no hay deadlock.
 */
export async function approveCampaignSnapshot(
  campaignId: string,
  opts: { adminId: string; entriesHash: string; now?: Date }
): Promise<SnapshotResult> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(async (tx): Promise<SnapshotResult> => {
    await tx.$queryRaw`SELECT campaign_id FROM Campaign WHERE campaign_id = ${campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findUnique({
      where: { campaign_id: campaignId },
      select: { campaign_id: true, admin_id: true, status: true },
    });
    if (!campaign || campaign.admin_id !== opts.adminId) return fail(404, NOT_FOUND);

    const snap = await loadSnapshot(tx, campaignId);
    if (!snap) return fail(409, "Primero congela los elegibles.");

    if (snap.status !== "pending_approval") {
      if (snap.status === "approved" && snap.entries_hash === opts.entriesHash) {
        return { ok: true, created: false, snapshot: toView(snap) };
      }
      return fail(409, `El snapshot ya no se puede aprobar: está ${snap.status}.`);
    }
    if (opts.entriesHash !== snap.entries_hash) {
      return fail(409, "Los elegibles cambiaron; revisa el snapshot antes de aprobar.");
    }
    if (hashStoredEntries(snap.entries) !== snap.entries_hash) {
      return fail(409, "El snapshot fue alterado; no se puede aprobar.");
    }
    const payable = await assertCampaignPayable(campaignId);
    if (!payable.ok) return fail(payable.status, payable.error);

    const updated = await tx.campaignSnapshot.update({
      where: { snapshot_id: snap.snapshot_id },
      data: { status: "approved", approved_by_user_id: opts.adminId, approved_at: now },
    });
    await tx.campaign.update({
      where: { campaign_id: campaignId },
      data: { status: "approved", approved_at: now, approved_by_user_id: opts.adminId },
    });
    return {
      ok: true,
      created: false,
      snapshot: toView({ ...snap, status: "approved", approved_at: updated?.approved_at ?? now }),
    };
  });
}
