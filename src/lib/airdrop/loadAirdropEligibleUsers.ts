import prisma from "src/lib/db";

import {
  normalizeAirdropAssetCode,
  normalizeAirdropAudience,
  normalizeAirdropCriteria,
  type AirdropAssetCode,
  type AirdropAudience,
  type AirdropCriteria,
} from "src/lib/airdrop/constants";
import {
  applyAirdropSharePercents,
  type AirdropEligibleInput,
} from "src/lib/airdrop/eligibleUsers";
import type { AirdropUserRow } from "src/lib/airdrop/types";
import { CHARGE_STATUS_CREDITED } from "src/lib/charges/constants";
import { visitDayKey } from "src/lib/establishment/presentation";

export type AirdropConfigSnapshot = {
  config_id: string;
  amount: number;
  asset: AirdropAssetCode;
  max_users: number;
  scheduled_date: Date;
  scheduled_end_date: Date | null;
  periodicity_months: number;
  criteria: AirdropCriteria;
  audience: AirdropAudience;
};

type BusinessStats = { tonkis: number; spent: number; days: Set<string> };

/** Tonkis, pesos y días de visita de cada cliente en los negocios de este administrador. */
async function loadBusinessStats(
  adminUserId: string
): Promise<Map<string, BusinessStats>> {
  const establishments = await prisma.establishment.findMany({
    where: { admin_id: adminUserId },
    select: { establishment_id: true },
  });
  const ids = establishments.map((e) => e.establishment_id);
  const stats = new Map<string, BusinessStats>();
  if (ids.length === 0) return stats;

  const entry = (userId: string): BusinessStats => {
    let row = stats.get(userId);
    if (!row) {
      row = { tonkis: 0, spent: 0, days: new Set() };
      stats.set(userId, row);
    }
    return row;
  };

  const [rewards, charges, checkIns] = await Promise.all([
    prisma.reward.groupBy({
      by: ["user_id"],
      where: { establishment_id: { in: ids } },
      _sum: { points: true },
    }),
    prisma.charge.findMany({
      where: {
        establishment_id: { in: ids },
        status: CHARGE_STATUS_CREDITED,
        claimed_by_user_id: { not: null },
      },
      select: { claimed_by_user_id: true, amount: true, updated_at: true },
    }),
    prisma.establishmentCheckIn.findMany({
      where: { establishment_id: { in: ids } },
      select: { user_id: true, day: true },
    }),
  ]);

  for (const r of rewards) entry(r.user_id).tonkis = r._sum.points ?? 0;
  for (const c of charges) {
    const row = entry(c.claimed_by_user_id as string);
    row.spent += Number(c.amount);
    row.days.add(visitDayKey(c.updated_at));
  }
  for (const c of checkIns) entry(c.user_id).days.add(c.day);
  return stats;
}

/**
 * Lista elegible del airdrop. La audiencia decide quién entra (`all`: cualquier cliente con
 * Tonkis; `hive`: solo quien tiene visitas a este negocio). El criterio decide el peso del
 * reparto: Tonkis, visitas o pesos consumidos. Con `all` los Tonkis son los de por vida en
 * toda la red; con `hive` son los ganados en este negocio.
 */
export async function loadAirdropEligibleUsers(adminUserId: string): Promise<{
  config: AirdropConfigSnapshot | null;
  sourcePublicKey: string | null;
  users: AirdropUserRow[];
}> {
  const [config, adminUser] = await Promise.all([
    prisma.airdropConfig.findFirst({
      where: { user_id: adminUserId },
      orderBy: { created_at: "desc" },
    }),
    prisma.user.findUnique({
      where: { user_id: adminUserId },
      select: { wallet_address: true },
    }),
  ]);

  const criteria = normalizeAirdropCriteria(config?.criteria);
  const audience = normalizeAirdropAudience(config?.audience);
  const limit =
    config?.max_users && config.max_users > 0 ? config.max_users : 10;

  const business = await loadBusinessStats(adminUserId);

  let candidateIds: string[];
  const globalPoints = new Map<string, number>();
  if (audience === "hive") {
    candidateIds = [...business.entries()]
      .filter(([, s]) => s.days.size > 0)
      .map(([id]) => id);
  } else {
    const grouped = await prisma.reward.groupBy({
      by: ["user_id"],
      _sum: { points: true },
    });
    for (const g of grouped) globalPoints.set(g.user_id, g._sum.points ?? 0);
    candidateIds = grouped
      .filter((g) => (g._sum.points ?? 0) >= 1)
      .map((g) => g.user_id);
  }

  const customers =
    candidateIds.length === 0
      ? []
      : await prisma.user.findMany({
          where: {
            user_id: { in: candidateIds },
            type: { notIn: ["admin", "staff"] },
          },
          select: { user_id: true, name: true, wallet_address: true },
        });

  const ranked: AirdropEligibleInput[] = customers
    .map((user) => {
      const b = business.get(user.user_id);
      const tonkis =
        audience === "hive"
          ? (b?.tonkis ?? 0)
          : (globalPoints.get(user.user_id) ?? 0);
      const visits = b?.days.size ?? 0;
      const spent = Math.round((b?.spent ?? 0) * 100) / 100;
      const score =
        criteria === "visits" ? visits : criteria === "spent" ? spent : tonkis;
      return {
        user_id: user.user_id,
        name: user.name,
        wallet_address: user.wallet_address,
        tonkis,
        visits,
        spent,
        score,
      };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return {
    config: config
      ? {
          config_id: config.config_id,
          amount: config.amount,
          asset: normalizeAirdropAssetCode(config.asset),
          max_users: config.max_users,
          scheduled_date: config.scheduled_date,
          scheduled_end_date: config.scheduled_end_date,
          periodicity_months: config.periodicity_months,
          criteria,
          audience,
        }
      : null,
    sourcePublicKey: adminUser?.wallet_address ?? null,
    users: applyAirdropSharePercents(ranked),
  };
}
