import { createHash } from "node:crypto";
import { Prisma } from "src/generated/prisma/client";
import { rankLoyalty, type LoyaltyCriteria, type LoyaltyStats } from "src/lib/loyalty/ranking";
import { visitDayKey } from "src/lib/establishment/presentation";

/**
 * Congelado puro (sin BD ni red) del ranking y los montos de un campaign.
 * El orden y el puntaje salen del ranking compartido de loyalty (`rankLoyalty`).
 */

export type CampaignCharge = {
  user_id: string;
  establishment_id: string;
  amount: Prisma.Decimal;
  points: number;
  credited_at: Date;
};

export type CampaignVisitStats = {
  user_id: string;
  visits: number;
  tonkis: number;
  /** Pesos, 2 decimales. */
  spent: number;
};

/**
 * Estadísticas por usuario dentro de la ventana del campaign. Solo cuentan los cargos del
 * negocio indicado cuyo día local (CDMX) cae entre `startDay` y `endDay` (AAAA-MM-DD,
 * inclusive). Las visitas son días locales distintos: varias compras el mismo día son una.
 */
export function campaignVisitStats(
  charges: CampaignCharge[],
  scope: { establishmentId: string; startDay: string; endDay: string }
): CampaignVisitStats[] {
  const byUser = new Map<string, { days: Set<string>; tonkis: number; spent: Prisma.Decimal }>();
  for (const c of charges) {
    if (c.establishment_id !== scope.establishmentId) continue;
    const day = visitDayKey(c.credited_at);
    if (day < scope.startDay || day > scope.endDay) continue;
    let acc = byUser.get(c.user_id);
    if (!acc) {
      acc = { days: new Set(), tonkis: 0, spent: new Prisma.Decimal(0) };
      byUser.set(c.user_id, acc);
    }
    acc.days.add(day);
    acc.tonkis += c.points;
    acc.spent = acc.spent.plus(c.amount);
  }
  return [...byUser.entries()].map(([user_id, acc]) => ({
    user_id,
    visits: acc.days.size,
    tonkis: acc.tonkis,
    spent: acc.spent.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber(),
  }));
}

export type SnapshotCustomer = { user_id: string; wallet_address: string | null };

export type FrozenEntry = {
  user_id: string;
  wallet_address: string;
  qualified_visits: number;
  tonkis: number;
  spent: Prisma.Decimal;
  score: Prisma.Decimal;
  rank: number;
  amount: Prisma.Decimal;
};

export type FrozenSnapshot = {
  entries: FrozenEntry[];
  total_customers_amount: Prisma.Decimal;
  merchant_amount: Prisma.Decimal;
  entries_hash: string;
};

const ZERO = new Prisma.Decimal(0);

/** Trunca a 7 decimales (precisión de Stellar). */
function floor7(d: Prisma.Decimal): Prisma.Decimal {
  return d.toDecimalPlaces(7, Prisma.Decimal.ROUND_DOWN);
}

/**
 * Arma el snapshot congelado: elegibles (wallet no vacía y visitas mínimas), ranking
 * compartido, y reparto proporcional al puntaje truncado a 7 decimales. El polvo del
 * truncado va al rank 1 para que la suma de montos sea exactamente el pool de clientes.
 *
 * Pools: clientes = max(0, principal + min(0, netYield)); comercio = max(0, netYield).
 * Sin elegibles, todo el pool de clientes pasa al comercio.
 */
export function buildSnapshot(input: {
  stats: CampaignVisitStats[];
  customers: SnapshotCustomer[];
  criteria: LoyaltyCriteria;
  maxWinners: number;
  minQualifiedVisits: number;
  principal: Prisma.Decimal;
  netYield: Prisma.Decimal;
}): FrozenSnapshot {
  const wallets = new Map<string, string>();
  for (const c of input.customers) {
    const w = c.wallet_address?.trim();
    if (w) wallets.set(c.user_id, w);
  }

  const eligible: (LoyaltyStats & { wallet_address: string })[] = [];
  for (const s of input.stats) {
    const wallet = wallets.get(s.user_id);
    if (!wallet || s.visits < input.minQualifiedVisits) continue;
    eligible.push({ ...s, wallet_address: wallet });
  }

  const ranked = rankLoyalty(eligible, input.criteria, input.maxWinners);

  // PENDIENTE DE CONFIRMAR CON EL PM (nota para quien revise este commit, persona o IA):
  // la tarjeta de la tarea 6 no define cómo se reparte el rendimiento neto del campaign.
  // Esto es una PROPUESTA de Backend 2, no una regla confirmada; avisar al PM para que la
  // apruebe o la cambie antes de producción:
  //   - Rendimiento neto negativo: se descuenta del pool de clientes.
  //   - Rendimiento neto positivo: va completo al comercio.
  //   - Sin elegibles: todo (principal + rendimiento) va al comercio.
  const negativeYield = Prisma.Decimal.min(ZERO, input.netYield);
  const customersPool = Prisma.Decimal.max(ZERO, input.principal.plus(negativeYield));
  const positiveYield = Prisma.Decimal.max(ZERO, input.netYield);

  if (ranked.length === 0) {
    return {
      entries: [],
      total_customers_amount: ZERO,
      merchant_amount: Prisma.Decimal.max(ZERO, input.principal.plus(input.netYield)),
      entries_hash: snapshotEntriesHash([]),
    };
  }

  const scores = ranked.map((r) => new Prisma.Decimal(r.score));
  const totalScore = scores.reduce((a, b) => a.plus(b), ZERO);
  const amounts = scores.map((s) => floor7(customersPool.times(s).div(totalScore)));
  const dust = customersPool.minus(amounts.reduce((a, b) => a.plus(b), ZERO));
  amounts[0] = amounts[0].plus(dust);

  const entries: FrozenEntry[] = ranked.map((r, i) => ({
    user_id: r.user_id,
    wallet_address: r.wallet_address,
    qualified_visits: r.visits,
    tonkis: r.tonkis,
    spent: new Prisma.Decimal(r.spent).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
    score: scores[i],
    rank: r.rank,
    amount: amounts[i],
  }));

  return {
    entries,
    total_customers_amount: customersPool,
    merchant_amount: positiveYield,
    entries_hash: snapshotEntriesHash(entries),
  };
}

/**
 * Hash sha256 (hex) de la representación canónica del snapshot: entradas ordenadas por rank,
 * una línea `rank|user_id|wallet|visitas|tonkis|spent|score|amount` por entrada. No depende
 * del orden del arreglo de entrada.
 */
export function snapshotEntriesHash(entries: FrozenEntry[]): string {
  const canonical = [...entries]
    .sort((a, b) => a.rank - b.rank)
    .map((e) =>
      [
        e.rank,
        e.user_id,
        e.wallet_address,
        e.qualified_visits,
        e.tonkis,
        e.spent.toFixed(2),
        e.score.toFixed(7),
        e.amount.toFixed(7),
      ].join("|")
    )
    .join("\n");
  return createHash("sha256").update(canonical).digest("hex");
}
