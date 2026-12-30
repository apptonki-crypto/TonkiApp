import { visitDayKey } from "src/lib/establishment/presentation";

/** Día local (YYYY-MM-DD, hora de la Ciudad de México), igual que las visitas. */
export const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const DAY_MS = 24 * 60 * 60 * 1000;

function toUtcMidnight(day: string): number | null {
  if (!DAY_KEY_PATTERN.test(day)) return null;
  const [y, m, d] = day.split("-").map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const back = new Date(ms);
  // Rechaza fechas que no existen (2026-02-30).
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) {
    return null;
  }
  return ms;
}

export function isDayKey(day: string): boolean {
  return toUtcMidnight(day) !== null;
}

export function todayKey(now: Date): string {
  return visitDayKey(now);
}

export function addDays(day: string, n: number): string {
  const ms = toUtcMidnight(day);
  if (ms === null) throw new Error(`Día no válido: ${day}`);
  return new Date(ms + n * DAY_MS).toISOString().slice(0, 10);
}

/** Días entre `from` y `to`, contando ambos. 0 o negativo si `to` va antes. */
export function daysInclusive(from: string, to: string): number {
  const a = toUtcMidnight(from);
  const b = toUtcMidnight(to);
  if (a === null || b === null) throw new Error("Día no válido");
  return Math.round((b - a) / DAY_MS) + 1;
}

export function listDays(from: string, to: string): string[] {
  const count = daysInclusive(from, to);
  return Array.from({ length: Math.max(count, 0) }, (_, i) => addDays(from, i));
}
