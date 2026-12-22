import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  coupon: { findUnique: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { redeemCoupon } from "./redeem";

const NOW = new Date("2026-12-17T12:00:00.000Z");
const actor = { userId: "admin-1", adminId: "admin-1" };

function coupon(over: Record<string, unknown> = {}) {
  return {
    coupon_id: "c-1",
    code: "ABCDEFGH23",
    title: "Te extrañamos",
    benefit: "10% de descuento en tu próxima visita",
    status: "issued",
    expires_at: new Date("2026-12-20T00:00:00.000Z"),
    establishment_id: "est-1",
    establishment: { admin_id: "admin-1" },
    ...over,
  };
}

describe("redeemCoupon", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.coupon.findUnique.mockResolvedValue(coupon());
    prismaMock.coupon.updateMany.mockResolvedValue({ count: 1 });
  });

  it("400 con código inválido", async () => {
    const r = await redeemCoupon("xx", actor, NOW);
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(prismaMock.coupon.findUnique).not.toHaveBeenCalled();
  });

  it("404 si no existe", async () => {
    prismaMock.coupon.findUnique.mockResolvedValue(null);
    expect(await redeemCoupon("ABCDEFGH23", actor, NOW)).toEqual({ ok: false, status: 404, error: "Ese cupón no existe." });
  });

  it("404 si es de otro negocio", async () => {
    prismaMock.coupon.findUnique.mockResolvedValue(coupon({ establishment: { admin_id: "otro" } }));
    expect(await redeemCoupon("ABCDEFGH23", actor, NOW)).toMatchObject({ ok: false, status: 404 });
    expect(prismaMock.coupon.updateMany).not.toHaveBeenCalled();
  });

  it("404 si el mesero es de otro local", async () => {
    const r = await redeemCoupon("ABCDEFGH23", { ...actor, establishmentId: "est-2" }, NOW);
    expect(r).toMatchObject({ ok: false, status: 404 });
    expect(prismaMock.coupon.updateMany).not.toHaveBeenCalled();
  });

  it("409 si ya se usó", async () => {
    prismaMock.coupon.findUnique.mockResolvedValue(coupon({ status: "redeemed" }));
    expect(await redeemCoupon("ABCDEFGH23", actor, NOW)).toEqual({ ok: false, status: 409, error: "Ese cupón ya se usó." });
  });

  it("409 si venció y lo marca expired", async () => {
    prismaMock.coupon.findUnique.mockResolvedValue(coupon({ expires_at: new Date("2026-12-17T12:00:00.000Z") }));
    expect(await redeemCoupon("ABCDEFGH23", actor, NOW)).toEqual({ ok: false, status: 409, error: "Ese cupón ya venció." });
    expect(prismaMock.coupon.updateMany).toHaveBeenCalledWith({
      where: { coupon_id: "c-1", status: "issued" },
      data: { status: "expired" },
    });
  });

  it("409 si ya estaba expired, sin actualizar", async () => {
    prismaMock.coupon.findUnique.mockResolvedValue(coupon({ status: "expired" }));
    expect(await redeemCoupon("ABCDEFGH23", actor, NOW)).toMatchObject({ ok: false, status: 409, error: "Ese cupón ya venció." });
    expect(prismaMock.coupon.updateMany).not.toHaveBeenCalled();
  });

  it("ok: canjea con where exacto (admin y mesero de su local)", async () => {
    const r = await redeemCoupon("abcd-efgh23", { ...actor, userId: "mesero-1", establishmentId: "est-1" }, NOW);
    expect(r).toEqual({
      ok: true,
      coupon: {
        coupon_id: "c-1",
        code: "ABCDEFGH23",
        title: "Te extrañamos",
        benefit: "10% de descuento en tu próxima visita",
        redeemed_at: NOW.toISOString(),
        establishment_id: "est-1",
      },
    });
    expect(prismaMock.coupon.updateMany).toHaveBeenCalledWith({
      where: { coupon_id: "c-1", status: "issued", expires_at: { gt: NOW } },
      data: { status: "redeemed", redeemed_at: NOW, redeemed_by_user_id: "mesero-1" },
    });
  });

  it("carrera: count 0 es 409 ya usado", async () => {
    prismaMock.coupon.updateMany.mockResolvedValue({ count: 0 });
    expect(await redeemCoupon("ABCDEFGH23", actor, NOW)).toEqual({ ok: false, status: 409, error: "Ese cupón ya se usó." });
  });
});
