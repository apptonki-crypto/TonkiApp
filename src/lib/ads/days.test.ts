import { describe, expect, it } from "vitest";

import { addDays, daysInclusive, isDayKey, listDays, todayKey } from "./days";

describe("días locales de los anuncios", () => {
  it("valida AAAA-MM-DD y rechaza fechas que no existen", () => {
    expect(isDayKey("2026-12-19")).toBe(true);
    expect(isDayKey("2026-02-30")).toBe(false);
    expect(isDayKey("19/12/2026")).toBe(false);
  });

  it("hoy es el día de la Ciudad de México, no el de UTC", () => {
    // 03:00 UTC del 14 = 21:00 del 13 en CDMX.
    expect(todayKey(new Date("2026-12-14T03:00:00Z"))).toBe("2026-12-13");
  });

  it("cuenta días inclusive y cruza meses y años", () => {
    expect(daysInclusive("2026-12-19", "2026-12-19")).toBe(1);
    expect(daysInclusive("2026-12-30", "2027-01-02")).toBe(4);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(listDays("2026-12-30", "2027-01-01")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01"]);
  });
});
