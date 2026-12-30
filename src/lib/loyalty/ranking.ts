import type { AirdropCriteria } from "src/lib/airdrop/constants";

/**
 * Ranking de loyalty compartido por el airdrop y los campaigns: un solo lugar decide cómo se
 * puntúa y ordena a los clientes de un negocio.
 */
export type LoyaltyCriteria = AirdropCriteria;

export type LoyaltyStats = {
  user_id: string;
  /** Tonkis ganados en el negocio. */
  tonkis: number;
  /** Días distintos con visita (hora CDMX). */
  visits: number;
  /** Pesos consumidos. */
  spent: number;
};

export type RankedLoyalty<T extends LoyaltyStats> = T & { score: number; rank: number };

/** Puntaje según el criterio: visitas, pesos consumidos o Tonkis. */
export function loyaltyScore(criteria: LoyaltyCriteria, s: LoyaltyStats): number {
  return criteria === "visits" ? s.visits : criteria === "spent" ? s.spent : s.tonkis;
}

/**
 * Ordena de mayor a menor puntaje y toma los primeros `limit`. Deja fuera a quien tiene
 * puntaje 0. Empates: más visitas, luego más Tonkis, luego `user_id` (orden estable y
 * reproducible: el mismo dato siempre da el mismo ranking).
 */
export function rankLoyalty<T extends LoyaltyStats>(
  rows: T[],
  criteria: LoyaltyCriteria,
  limit: number
): RankedLoyalty<T>[] {
  return rows
    .map((row) => ({ ...row, score: loyaltyScore(criteria, row) }))
    .filter((row) => row.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.visits - a.visits ||
        b.tonkis - a.tonkis ||
        (a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0)
    )
    .slice(0, Math.max(0, limit))
    .map((row, i) => ({ ...row, rank: i + 1 }));
}
