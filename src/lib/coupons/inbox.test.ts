import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  inboxMessage: { findMany: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
}));
vi.mock("src/lib/db", () => ({ default: db }));

import { listInbox, markInboxRead } from "./inbox";

const now = new Date("2026-12-14T12:00:00Z");
const row = (status: string, expires: string) => ({
  message_id: "m1",
  kind: "coupon",
  title: "t",
  body: "b",
  read_at: null,
  created_at: new Date("2026-12-10T00:00:00Z"),
  coupon: {
    code: "ABC",
    benefit: "10%",
    establishment_id: "e1",
    expires_at: new Date(expires),
    status,
    establishment: { name: "Local" },
  },
});

describe("listInbox", () => {
  beforeEach(() => vi.clearAllMocks());

  it("consulta por usuario, más nuevos primero, límite 50 por defecto y 100 máximo", async () => {
    db.inboxMessage.findMany.mockResolvedValue([]);
    await listInbox("u1", { now });
    expect(db.inboxMessage.findMany.mock.calls[0][0]).toMatchObject({
      where: { user_id: "u1" },
      orderBy: { created_at: "desc" },
      take: 50,
    });
    await listInbox("u1", { limit: 500, now });
    expect(db.inboxMessage.findMany.mock.calls[1][0].take).toBe(100);
  });

  it("marca expired un cupón issued ya vencido", async () => {
    db.inboxMessage.findMany.mockResolvedValue([
      row("issued", "2026-12-14T12:00:00Z"),
      row("issued", "2026-12-20T00:00:00Z"),
      row("redeemed", "2026-12-01T00:00:00Z"),
    ]);
    const r = await listInbox("u1", { now });
    expect(r.map((m) => m.coupon?.status)).toEqual(["expired", "issued", "redeemed"]);
    expect(r[0].coupon?.establishment_name).toBe("Local");
    expect(r[0].created_at).toBe("2026-12-10T00:00:00.000Z");
  });

  it("mensaje sin cupón", async () => {
    db.inboxMessage.findMany.mockResolvedValue([{ ...row("issued", "2026-12-20T00:00:00Z"), coupon: null }]);
    expect((await listInbox("u1", { now }))[0].coupon).toBeNull();
  });
});

describe("markInboxRead", () => {
  beforeEach(() => vi.clearAllMocks());

  it("true si lo marcó", async () => {
    db.inboxMessage.updateMany.mockResolvedValue({ count: 1 });
    expect(await markInboxRead("u1", "m1", now)).toBe(true);
    expect(db.inboxMessage.updateMany).toHaveBeenCalledWith({
      where: { message_id: "m1", user_id: "u1", read_at: null },
      data: { read_at: now },
    });
  });

  it("true si ya estaba leído", async () => {
    db.inboxMessage.updateMany.mockResolvedValue({ count: 0 });
    db.inboxMessage.findFirst.mockResolvedValue({ message_id: "m1" });
    expect(await markInboxRead("u1", "m1")).toBe(true);
  });

  it("false si no es del usuario", async () => {
    db.inboxMessage.updateMany.mockResolvedValue({ count: 0 });
    db.inboxMessage.findFirst.mockResolvedValue(null);
    expect(await markInboxRead("u1", "m1")).toBe(false);
  });
});
