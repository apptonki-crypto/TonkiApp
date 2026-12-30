import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  adBooking: { findMany: vi.fn() },
  adEvent: { createMany: vi.fn() },
  staffMember: { findUnique: vi.fn() },
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { adEventDedupeKey, recordAdEvents } from "./tracking";

const NOW = new Date("2026-12-14T18:00:00Z");
const booking = (id: string, admin = "negocio-1") => ({
  booking_id: id,
  placement_id: "pl-1",
  establishment_id: "est-1",
  admin_id: admin,
});

describe("recordAdEvents: impresiones y clics por placement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.adBooking.findMany.mockResolvedValue([booking("bk-1")]);
    prismaMock.staffMember.findUnique.mockResolvedValue(null);
    prismaMock.adEvent.createMany.mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length }));
  });

  it("guarda el evento con placement, local y día CDMX tomados de la reserva", async () => {
    const r = await recordAdEvents("u-1", [{ booking_id: "bk-1", type: "impression" }], NOW);
    expect(r).toEqual({ recorded: 1, duplicates: 0, ignored: 0 });
    const { data, skipDuplicates } = prismaMock.adEvent.createMany.mock.calls[0][0];
    expect(skipDuplicates).toBe(true);
    expect(data[0]).toMatchObject({
      booking_id: "bk-1",
      placement_id: "pl-1",
      establishment_id: "est-1",
      type: "impression",
      user_id: "u-1",
      day: "2026-12-14",
      dedupe_key: adEventDedupeKey("bk-1", "impression", "u-1", "2026-12-14"),
    });
  });

  it("solo cuenta anuncios confirmados y vigentes hoy en el placement de esos anuncios", async () => {
    await recordAdEvents("u-1", [{ booking_id: "bk-1", type: "impression" }], NOW);
    expect(prismaMock.adBooking.findMany.mock.calls[0][0].where).toEqual({
      status: "confirmed",
      start_day: { lte: "2026-12-14" },
      end_day: { gte: "2026-12-14" },
      placement: { active: true, bookings: { some: { booking_id: { in: ["bk-1"] } } } },
    });
  });

  it("un clic sin impresión guarda también la impresión (CTR nunca pasa de 1)", async () => {
    const r = await recordAdEvents("u-1", [{ booking_id: "bk-1", type: "click" }], NOW);
    const types = prismaMock.adEvent.createMany.mock.calls[0][0].data.map((d: { type: string }) => d.type);
    expect(types.sort()).toEqual(["click", "impression"]);
    expect(r).toEqual({ recorded: 2, duplicates: 0, ignored: 0 });
  });

  it("un anuncio vivo que no entra en la tira de este usuario no cuenta", async () => {
    const many = Array.from({ length: 40 }, (_, i) => booking(`bk-${i}`));
    prismaMock.adBooking.findMany.mockResolvedValue(many);
    const all = many.map((b) => ({ booking_id: b.booking_id, type: "impression" as const }));
    const r = await recordAdEvents("u-1", all, NOW);
    expect(r).toMatchObject({ recorded: 20, ignored: 20 });
  });

  it("un mesero del negocio dueño no cuenta", async () => {
    prismaMock.staffMember.findUnique.mockResolvedValue({ admin_id: "negocio-1", status: "active" });
    const r = await recordAdEvents("mesero-1", [{ booking_id: "bk-1", type: "impression" }], NOW);
    expect(r).toMatchObject({ recorded: 0, ignored: 1 });
  });

  it("un mesero revocado ya cuenta como cliente", async () => {
    prismaMock.staffMember.findUnique.mockResolvedValue({ admin_id: "negocio-1", status: "revoked" });
    expect(await recordAdEvents("mesero-1", [{ booking_id: "bk-1", type: "impression" }], NOW)).toMatchObject({ recorded: 1 });
  });

  it("anuncio no vigente o inexistente: se ignora y no escribe", async () => {
    prismaMock.adBooking.findMany.mockResolvedValue([]);
    const r = await recordAdEvents("u-1", [{ booking_id: "bk-x", type: "impression" }], NOW);
    expect(r).toEqual({ recorded: 0, duplicates: 0, ignored: 1 });
    expect(prismaMock.adEvent.createMany).not.toHaveBeenCalled();
  });

  it("el negocio viendo su propio anuncio no cuenta", async () => {
    const r = await recordAdEvents("negocio-1", [{ booking_id: "bk-1", type: "impression" }], NOW);
    expect(r).toMatchObject({ recorded: 0, ignored: 1 });
  });
});

describe("recordAdEvents: eventos repetidos deduplicados", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.adBooking.findMany.mockResolvedValue([booking("bk-1")]);
    prismaMock.staffMember.findUnique.mockResolvedValue(null);
  });

  it("repetidos en el mismo lote cuentan una vez; impresión y clic son distintos", async () => {
    prismaMock.adEvent.createMany.mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length }));
    const r = await recordAdEvents(
      "u-1",
      [
        { booking_id: "bk-1", type: "impression" },
        { booking_id: "bk-1", type: "impression" },
        { booking_id: "bk-1", type: "click" },
      ],
      NOW
    );
    expect(r).toEqual({ recorded: 2, duplicates: 1, ignored: 0 });
  });

  it("ya contado hoy: el índice único lo descarta y se reporta como duplicado", async () => {
    prismaMock.adEvent.createMany.mockResolvedValue({ count: 0 });
    const r = await recordAdEvents("u-1", [{ booking_id: "bk-1", type: "impression" }], NOW);
    expect(r).toEqual({ recorded: 0, duplicates: 1, ignored: 0 });
  });

  it("la llave depende de reserva, tipo, usuario y día", () => {
    const k = adEventDedupeKey("bk-1", "impression", "u-1", "2026-12-14");
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(adEventDedupeKey("bk-1", "impression", "u-1", "2026-12-14")).toBe(k);
    expect(adEventDedupeKey("bk-1", "click", "u-1", "2026-12-14")).not.toBe(k);
    expect(adEventDedupeKey("bk-1", "impression", "u-2", "2026-12-14")).not.toBe(k);
    expect(adEventDedupeKey("bk-1", "impression", "u-1", "2026-12-15")).not.toBe(k);
  });
});
