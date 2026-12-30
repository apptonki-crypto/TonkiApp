import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  adBooking: { create: vi.fn(), findMany: vi.fn() },
}));
const prismaMock = vi.hoisted(() => ({
  adBooking: { findUnique: vi.fn() },
  adPlacement: { findUnique: vi.fn() },
  establishment: { findFirst: vi.fn() },
  post: { findFirst: vi.fn() },
  user: { findUnique: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { createAdBooking } from "./booking";
import type { CreateAdBookingInput } from "./schemas";

const WALLET = `G${"T".repeat(55)}`;
// 18:00 UTC = 12:00 en CDMX: hoy es 2026-12-13.
const NOW = new Date("2026-12-13T18:00:00Z");
const checkDestination = vi.fn();
const deps = { now: () => NOW, checkDestination };

const PLACEMENT = {
  placement_id: "pl-1",
  code: "feed_sponsored_strip",
  active: true,
  price_per_day: new Prisma.Decimal("1"),
  price_asset_code: "XLM",
  price_asset_issuer: null,
  capacity_per_day: null as number | null,
};

const input = (over: Partial<CreateAdBookingInput> = {}): CreateAdBookingInput => ({
  placement_code: "feed_sponsored_strip",
  start_day: "2026-12-15",
  end_day: "2026-12-17",
  target_type: "establishment",
  title: "2x1 en cafés",
  image_url: null,
  idempotency_key: "compra-abc-123",
  ...over,
});

/** Fila como la devuelve Prisma con el select de la reserva. */
function row(over: Record<string, unknown> = {}) {
  return {
    booking_id: "bk-1",
    placement_id: "pl-1",
    establishment_id: "est-1",
    start_day: "2026-12-15",
    end_day: "2026-12-17",
    days: 3,
    price_per_day: new Prisma.Decimal("1"),
    amount: new Prisma.Decimal("3"),
    target_type: "establishment",
    target_post_id: null,
    title: "2x1 en cafés",
    image_url: null,
    status: "awaiting_payment",
    hold_expires_at: new Date(NOW.getTime() + 30 * 60_000),
    pay_asset_code: "XLM",
    pay_asset_issuer: null,
    pay_amount: new Prisma.Decimal("3"),
    pay_destination: WALLET,
    pay_memo: "tonki-0123456789abcdef",
    pay_network: "testnet",
    pay_tx_hash: null,
    pay_confirmed_at: null,
    created_at: NOW,
    placement: { code: "feed_sponsored_strip", price_asset_code: "XLM" },
    ...over,
  };
}

describe("createAdBooking: elegir fechas y reservar con crédito de prueba", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ADS_WALLET_ADDRESS", WALLET);
    checkDestination.mockResolvedValue("ok");
    prismaMock.adBooking.findUnique.mockResolvedValue(null);
    prismaMock.adPlacement.findUnique.mockResolvedValue(PLACEMENT);
    prismaMock.establishment.findFirst.mockResolvedValue({ establishment_id: "est-1" });
    prismaMock.user.findUnique.mockResolvedValue({ wallet_address: null });
    prismaMock.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    tx.adBooking.create.mockImplementation(async () => row());
  });
  afterEach(() => vi.unstubAllEnvs());

  it("crea la reserva sin pagar con precio congelado (días × precio) y devuelve el pago", async () => {
    const r = await createAdBooking("negocio-1", input(), deps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.created).toBe(true);
    const data = tx.adBooking.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      establishment_id: "est-1",
      days: 3,
      status: "awaiting_payment",
      pay_asset_code: "XLM",
      pay_destination: WALLET,
      pay_network: "testnet",
    });
    expect(data.amount.toString()).toBe("3");
    expect(data.hold_expires_at).toEqual(new Date(NOW.getTime() + 30 * 60_000));
    expect(r.intent).toMatchObject({ destination: WALLET, amount: "3.0000000", asset_code: "XLM" });
  });

  it("lee la wallet del negocio una sola vez y consulta Horizon en paralelo con la base", async () => {
    let releaseEstablishment: (v: unknown) => void = () => {};
    prismaMock.establishment.findFirst.mockReturnValue(new Promise((r) => (releaseEstablishment = r)));
    const pending = createAdBooking("negocio-1", input(), deps);
    // Mientras el local sigue sin responder, Horizon ya se consultó.
    await vi.waitFor(() => expect(checkDestination).toHaveBeenCalledOnce());
    releaseEstablishment({ establishment_id: "est-1" });
    expect((await pending).ok).toBe(true);
    expect(prismaMock.user.findUnique).toHaveBeenCalledOnce();
  });

  it("rechaza una fecha de inicio pasada", async () => {
    const r = await createAdBooking("negocio-1", input({ start_day: "2026-12-12", end_day: "2026-12-14" }), deps);
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(tx.adBooking.create).not.toHaveBeenCalled();
  });

  it("rechaza fin antes de inicio y más de 30 días", async () => {
    expect(await createAdBooking("n", input({ end_day: "2026-12-14" }), deps)).toMatchObject({ status: 400 });
    expect(await createAdBooking("n", input({ end_day: "2027-01-20" }), deps)).toMatchObject({ status: 400 });
  });

  it("la oferta del anuncio tiene que ser del negocio", async () => {
    prismaMock.post.findFirst.mockResolvedValue(null);
    const r = await createAdBooking("negocio-1", input({ target_type: "post", target_post_id: "post-ajeno" }), deps);
    expect(r).toMatchObject({ ok: false, status: 404 });
    expect(prismaMock.post.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { post_id: "post-ajeno", author_id: "negocio-1" } })
    );
  });

  it("un local que no es del negocio: 404", async () => {
    prismaMock.establishment.findFirst.mockResolvedValue(null);
    const r = await createAdBooking("negocio-1", input({ establishment_id: "otro" }), deps);
    expect(r).toMatchObject({ ok: false, status: 404 });
  });

  it("sin wallet de Tonki que cobre: 503 y no crea nada", async () => {
    vi.stubEnv("ADS_WALLET_ADDRESS", "");
    vi.stubEnv("MEMBERSHIP_WALLET_ADDRESS", "");
    const r = await createAdBooking("negocio-1", input(), deps);
    expect(r).toMatchObject({ ok: false, status: 503 });
    expect(tx.adBooking.create).not.toHaveBeenCalled();
  });
});

describe("createAdBooking: no cobra doble ni sobrevende", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ADS_WALLET_ADDRESS", WALLET);
    checkDestination.mockResolvedValue("ok");
    prismaMock.adPlacement.findUnique.mockResolvedValue(PLACEMENT);
    prismaMock.establishment.findFirst.mockResolvedValue({ establishment_id: "est-1" });
    prismaMock.user.findUnique.mockResolvedValue({ wallet_address: null });
    prismaMock.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
  });
  afterEach(() => vi.unstubAllEnvs());

  it("la misma llave devuelve la misma reserva y no crea otra", async () => {
    prismaMock.adBooking.findUnique.mockResolvedValue(row());
    const r = await createAdBooking("negocio-1", input(), deps);
    expect(r).toMatchObject({ ok: true, created: false, booking: { booking_id: "bk-1" } });
    expect(tx.adBooking.create).not.toHaveBeenCalled();
  });

  it("la misma llave con otras fechas: 409", async () => {
    prismaMock.adBooking.findUnique.mockResolvedValue(row({ end_day: "2026-12-20" }));
    const r = await createAdBooking("negocio-1", input(), deps);
    expect(r).toMatchObject({ ok: false, status: 409 });
  });

  it("dos peticiones a la vez con la misma llave: la que pierde devuelve la reserva de la que ganó", async () => {
    prismaMock.adBooking.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(row());
    tx.adBooking.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "6" })
    );
    const r = await createAdBooking("negocio-1", input(), deps);
    expect(r).toMatchObject({ ok: true, created: false, booking: { booking_id: "bk-1" } });
  });

  it("una reserva vencida repetida no trae pago a firmar", async () => {
    prismaMock.adBooking.findUnique.mockResolvedValue(row({ hold_expires_at: new Date(NOW.getTime() - 1) }));
    const r = await createAdBooking("negocio-1", input(), deps);
    expect(r).toMatchObject({ ok: true, booking: { status: "expired" }, intent: null });
  });

  it("sin límite de lugares no bloquea el placement", async () => {
    prismaMock.adBooking.findUnique.mockResolvedValue(null);
    tx.adBooking.create.mockResolvedValue(row());
    await createAdBooking("negocio-1", input(), deps);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("con límite: bloquea el placement y rechaza si un día ya está lleno", async () => {
    prismaMock.adBooking.findUnique.mockResolvedValue(null);
    prismaMock.adPlacement.findUnique.mockResolvedValue({ ...PLACEMENT, capacity_per_day: 1 });
    tx.adBooking.findMany.mockResolvedValue([{ start_day: "2026-12-16", end_day: "2026-12-16" }]);
    const r = await createAdBooking("negocio-1", input(), deps);
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(tx.adBooking.create).not.toHaveBeenCalled();
  });
});
