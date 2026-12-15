import { describe, expect, it } from "vitest";

import { countPerDay, isBookingLiveOn, occupiesSlot } from "./occupancy";

const NOW = new Date("2026-12-13T18:00:00Z");

describe("reserva confirmada aparece dentro de sus fechas", () => {
  const confirmed = { status: "confirmed", start_day: "2026-12-15", end_day: "2026-12-17" };

  it("se muestra el primer día, en medio y el último", () => {
    for (const day of ["2026-12-15", "2026-12-16", "2026-12-17"]) {
      expect(isBookingLiveOn(confirmed, day)).toBe(true);
    }
  });

  it("no se muestra antes ni después", () => {
    expect(isBookingLiveOn(confirmed, "2026-12-14")).toBe(false);
    expect(isBookingLiveOn(confirmed, "2026-12-18")).toBe(false);
  });

  it("sin pagar, vencida o cancelada nunca se muestra", () => {
    for (const status of ["awaiting_payment", "expired", "cancelled"]) {
      expect(isBookingLiveOn({ ...confirmed, status }, "2026-12-16")).toBe(false);
    }
  });
});

describe("qué ocupa lugar", () => {
  it("confirmada sí; sin pagar solo mientras dura el apartado", () => {
    expect(occupiesSlot({ status: "confirmed", hold_expires_at: new Date(0) }, NOW)).toBe(true);
    expect(occupiesSlot({ status: "awaiting_payment", hold_expires_at: new Date(NOW.getTime() + 60_000) }, NOW)).toBe(true);
    expect(occupiesSlot({ status: "awaiting_payment", hold_expires_at: new Date(NOW.getTime() - 1) }, NOW)).toBe(false);
    expect(occupiesSlot({ status: "expired", hold_expires_at: new Date(NOW.getTime() + 60_000) }, NOW)).toBe(false);
  });

  it("cuenta reservas por día dentro del rango", () => {
    const counts = countPerDay(
      [
        { start_day: "2026-12-14", end_day: "2026-12-15" },
        { start_day: "2026-12-15", end_day: "2026-12-20" },
      ],
      "2026-12-14",
      "2026-12-16"
    );
    expect(Object.fromEntries(counts)).toEqual({ "2026-12-14": 1, "2026-12-15": 2, "2026-12-16": 1 });
  });

  it("recorta reservas que empiezan antes o terminan después del rango e ignora las de fuera", () => {
    const counts = countPerDay(
      [
        { start_day: "2026-12-01", end_day: "2026-12-31" },
        { start_day: "2026-12-10", end_day: "2026-12-13" },
        { start_day: "2026-12-17", end_day: "2026-12-20" },
        { start_day: "2026-12-16", end_day: "2026-12-16" },
      ],
      "2026-12-14",
      "2026-12-16"
    );
    expect(Object.fromEntries(counts)).toEqual({ "2026-12-14": 1, "2026-12-15": 1, "2026-12-16": 2 });
  });
});
