import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  adBooking: { updateMany: vi.fn(), findMany: vi.fn() },
}));
const prismaMock = vi.hoisted(() => ({
  adBooking: { findFirst: vi.fn(), findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { settleAdBooking } from "./settle";

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const NOW = new Date("2026-12-13T18:00:00Z");
const verify = vi.fn();
const deps = { verify, now: () => NOW, horizonUrl: "https://horizon-testnet.example" };

function booking(over: Record<string, unknown> = {}) {
  return {
    booking_id: "bk-1",
    placement_id: "pl-1",
    admin_id: "negocio-1",
    start_day: "2026-12-15",
    end_day: "2026-12-17",
    status: "awaiting_payment",
    hold_expires_at: new Date(NOW.getTime() + 10 * 60_000),
    pay_asset_code: "XLM",
    pay_asset_issuer: null,
    pay_amount: new Prisma.Decimal("3"),
    pay_destination: `G${"T".repeat(55)}`,
    pay_memo: "tonki-0123456789abcdef",
    pay_network: "testnet",
    pay_tx_hash: null,
    placement: { capacity_per_day: null },
    ...over,
  };
}

describe("settleAdBooking: confirmar el pago", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.adBooking.findFirst.mockResolvedValue(booking());
    prismaMock.adBooking.findUnique.mockResolvedValue(null);
    prismaMock.user.findUnique.mockResolvedValue({ wallet_address: null });
    prismaMock.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    tx.adBooking.updateMany.mockResolvedValue({ count: 1 });
    verify.mockResolvedValue({ ok: true, paid: new Prisma.Decimal("3") });
  });

  it("verifica en Horizon con memo, destino y monto de la reserva y la confirma", async () => {
    const r = await settleAdBooking("negocio-1", "bk-1", HASH, deps);
    expect(r).toEqual({ ok: true, booking_id: "bk-1", start_day: "2026-12-15", end_day: "2026-12-17" });
    expect(verify.mock.calls[0][1]).toMatchObject({ hash: HASH, memo: "tonki-0123456789abcdef" });
    expect(tx.adBooking.updateMany).toHaveBeenCalledWith({
      where: { booking_id: "bk-1", status: { in: ["awaiting_payment", "expired"] }, pay_tx_hash: null },
      data: { status: "confirmed", pay_tx_hash: HASH, pay_confirmed_at: NOW },
    });
  });

  it("hash inválido: 400 sin ir a la red", async () => {
    expect(await settleAdBooking("negocio-1", "bk-1", "xyz", deps)).toMatchObject({ status: 400 });
    expect(verify).not.toHaveBeenCalled();
  });

  it("reserva de otro negocio o inexistente: 404", async () => {
    prismaMock.adBooking.findFirst.mockResolvedValue(null);
    expect(await settleAdBooking("negocio-1", "bk-x", HASH, deps)).toMatchObject({ status: 404 });
  });

  it("la red aún no la ve: 202 para reintentar", async () => {
    verify.mockResolvedValue({ ok: false, reason: "not_found" });
    expect(await settleAdBooking("negocio-1", "bk-1", HASH, deps)).toMatchObject({ status: 202, retry: true });
    expect(tx.adBooking.updateMany).not.toHaveBeenCalled();
  });

  it("pago menor al precio: 402 y no confirma", async () => {
    verify.mockResolvedValue({ ok: false, reason: "underpaid" });
    expect(await settleAdBooking("negocio-1", "bk-1", HASH, deps)).toMatchObject({ status: 402 });
    expect(tx.adBooking.updateMany).not.toHaveBeenCalled();
  });

  it("pago válido que llega después de vencer el apartado: se confirma igual", async () => {
    prismaMock.adBooking.findFirst.mockResolvedValue(
      booking({ status: "expired", hold_expires_at: new Date(NOW.getTime() - 60_000) })
    );
    expect(await settleAdBooking("negocio-1", "bk-1", HASH, deps)).toMatchObject({ ok: true });
  });

  it("una reserva cancelada no se confirma", async () => {
    prismaMock.adBooking.findFirst.mockResolvedValue(booking({ status: "cancelled" }));
    expect(await settleAdBooking("negocio-1", "bk-1", HASH, deps)).toMatchObject({ status: 409 });
    expect(verify).not.toHaveBeenCalled();
  });
});

describe("settleAdBooking: no cobra doble", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.adBooking.findFirst.mockResolvedValue(booking());
    prismaMock.adBooking.findUnique.mockResolvedValue(null);
    prismaMock.user.findUnique.mockResolvedValue({ wallet_address: null });
    prismaMock.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    verify.mockResolvedValue({ ok: true, paid: new Prisma.Decimal("3") });
  });

  it("reenviar el mismo hash de una reserva ya confirmada: éxito, sin volver a la red", async () => {
    prismaMock.adBooking.findFirst.mockResolvedValue(booking({ status: "confirmed", pay_tx_hash: HASH }));
    expect(await settleAdBooking("negocio-1", "bk-1", HASH, deps)).toMatchObject({ ok: true });
    expect(verify).not.toHaveBeenCalled();
  });

  it("otro hash para una reserva ya pagada: 409", async () => {
    prismaMock.adBooking.findFirst.mockResolvedValue(booking({ status: "confirmed", pay_tx_hash: HASH }));
    expect(await settleAdBooking("negocio-1", "bk-1", OTHER, deps)).toMatchObject({ status: 409 });
  });

  it("un hash que ya pagó otra reserva: 409", async () => {
    prismaMock.adBooking.findUnique.mockResolvedValue({ booking_id: "bk-otra" });
    expect(await settleAdBooking("negocio-1", "bk-1", HASH, deps)).toMatchObject({ status: 409 });
    expect(verify).not.toHaveBeenCalled();
  });

  it("dos confirmaciones a la vez con el mismo hash: la que pierde también responde éxito", async () => {
    tx.adBooking.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.adBooking.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ status: "confirmed", pay_tx_hash: HASH });
    expect(await settleAdBooking("negocio-1", "bk-1", HASH, deps)).toMatchObject({ ok: true });
  });

  it("dos hashes distintos a la vez para la misma reserva: el que pierde recibe 409", async () => {
    tx.adBooking.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.adBooking.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ status: "confirmed", pay_tx_hash: OTHER });
    expect(await settleAdBooking("negocio-1", "bk-1", HASH, deps)).toMatchObject({ status: 409 });
  });

  it("el mismo hash en dos reservas a la vez: el índice único deja solo una", async () => {
    tx.adBooking.updateMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "6" })
    );
    expect(await settleAdBooking("negocio-1", "bk-1", HASH, deps)).toMatchObject({ status: 409 });
  });

  it("con límite y apartado vencido: si ya no hay lugar, no confirma", async () => {
    prismaMock.adBooking.findFirst.mockResolvedValue(
      booking({
        status: "expired",
        hold_expires_at: new Date(NOW.getTime() - 60_000),
        placement: { capacity_per_day: 1 },
      })
    );
    tx.adBooking.findMany.mockResolvedValue([{ start_day: "2026-12-16", end_day: "2026-12-16" }]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await settleAdBooking("negocio-1", "bk-1", HASH, deps)).toMatchObject({ status: 409 });
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.adBooking.updateMany).not.toHaveBeenCalled();
  });
});
