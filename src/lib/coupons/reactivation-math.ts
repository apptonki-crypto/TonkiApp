import { daysInclusive } from "src/lib/ads/days";

export type LastVisit = { user_id: string; establishment_id: string; last_visit_day: string };

const HOUR_MS = 60 * 60 * 1000;

/** Días completos entre la última visita y hoy, sin contar ninguno de los dos (mínimo 0). */
export function fullDaysWithoutVisit(lastVisitDay: string, today: string): number {
  return Math.max(daysInclusive(lastVisitDay, today) - 2, 0);
}

export function episodeKey(v: LastVisit): string {
  return `${v.user_id}|${v.establishment_id}|${v.last_visit_day}`;
}

/** Por (cliente, tienda) se queda con el día de visita más reciente. */
export function mergeLastVisits(rows: LastVisit[]): LastVisit[] {
  const best = new Map<string, LastVisit>();
  for (const r of rows) {
    const k = `${r.user_id}|${r.establishment_id}`;
    const prev = best.get(k);
    if (!prev || r.last_visit_day > prev.last_visit_day) best.set(k, r);
  }
  return [...best.values()];
}

/** Candidatos a cupón: ya cumplieron los días sin visita y su episodio no existe todavía. */
export function pickReactivationCandidates(input: {
  today: string;
  gapDays: number;
  lastVisits: LastVisit[];
  existingEpisodeKeys: Set<string>;
}): LastVisit[] {
  return input.lastVisits
    .filter(
      (v) =>
        fullDaysWithoutVisit(v.last_visit_day, input.today) >= input.gapDays &&
        !input.existingEpisodeKeys.has(episodeKey(v)),
    )
    .sort(
      (a, b) =>
        a.establishment_id.localeCompare(b.establishment_id) || a.user_id.localeCompare(b.user_id),
    );
}

export function couponExpiresAt(now: Date, couponDays: number): Date {
  return new Date(now.getTime() + couponDays * 24 * HOUR_MS);
}
