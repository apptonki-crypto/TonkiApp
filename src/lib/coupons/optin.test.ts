import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  establishment: { findUnique: vi.fn() },
  promoOptIn: { upsert: vi.fn() },
}));
vi.mock("src/lib/db", () => ({ default: db }));

import { setPromoOptIn } from "./optin";

const now = new Date("2026-12-14T12:00:00Z");

describe("setPromoOptIn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.establishment.findUnique.mockResolvedValue({ establishment_id: "e1" });
    db.promoOptIn.upsert.mockResolvedValue({});
  });

  it("404 si el local no existe", async () => {
    db.establishment.findUnique.mockResolvedValue(null);
    const r = await setPromoOptIn("u1", "e1", true, now);
    expect(r).toEqual({ ok: false, status: 404, error: "Ese local no existe." });
    expect(db.promoOptIn.upsert).not.toHaveBeenCalled();
  });

  it("opt-in guarda opted_in_at", async () => {
    const r = await setPromoOptIn("u1", "e1", true, now);
    expect(r).toEqual({ ok: true, opt_in: { establishment_id: "e1", opted_in: true } });
    const arg = db.promoOptIn.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ user_id_establishment_id: { user_id: "u1", establishment_id: "e1" } });
    expect(arg.create).toMatchObject({ opted_in: true, opted_in_at: now });
    expect(arg.update).toMatchObject({ opted_in: true, opted_in_at: now });
  });

  it("opt-out guarda opted_out_at", async () => {
    await setPromoOptIn("u1", "e1", false, now);
    const arg = db.promoOptIn.upsert.mock.calls[0][0];
    expect(arg.update).toMatchObject({ opted_in: false, opted_out_at: now });
    expect(arg.update.opted_in_at).toBeUndefined();
  });
});
