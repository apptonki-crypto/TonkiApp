import { describe, expect, it } from "vitest";

import { readReactivationConfig, REACTIVATION_JOB_NAME } from "./config";

describe("readReactivationConfig", () => {
  it("defaults sin variables", () => {
    expect(readReactivationConfig({})).toEqual({
      gapDays: 15,
      couponDays: 7,
      benefit: "10% de descuento en tu próxima visita",
    });
    expect(REACTIVATION_JOB_NAME).toBe("reactivation");
  });

  it("valores inválidos vuelven al default", () => {
    for (const d of ["0", "91", "abc", "1.5", "-3", ""]) {
      expect(readReactivationConfig({ REACTIVATION_COUPON_DAYS: d }).couponDays).toBe(7);
    }
    const r = readReactivationConfig({ REACTIVATION_COUPON_BENEFIT: "   " });
    expect(r.benefit).toBe("10% de descuento en tu próxima visita");
    expect(readReactivationConfig({ REACTIVATION_COUPON_BENEFIT: "x".repeat(256) }).benefit).toMatch(/^10%/);
  });

  it("valores válidos", () => {
    expect(
      readReactivationConfig({ REACTIVATION_COUPON_DAYS: " 30 ", REACTIVATION_COUPON_BENEFIT: " Café gratis " }),
    ).toEqual({ gapDays: 15, couponDays: 30, benefit: "Café gratis" });
    expect(readReactivationConfig({ REACTIVATION_COUPON_DAYS: "1" }).couponDays).toBe(1);
    expect(readReactivationConfig({ REACTIVATION_COUPON_DAYS: "90" }).couponDays).toBe(90);
  });
});
