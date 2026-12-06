import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const prismaMock = vi.hoisted(() => ({
  charge: { findUnique: vi.fn(), updateMany: vi.fn() },
  user: { findUnique: vi.fn() },
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { lockPaymentIntent } from "./intent";

const token = "abcdefghijklmnopqrstuv";
const NOW = new Date("2026-12-06T12:00:00Z");
const checkDestination = vi.fn();
const deps = {
  now: () => NOW,
  readRate: async () => new Prisma.Decimal("2"),
  checkDestination,
};

function charge(overrides: Record<string, unknown> = {}) {
  return {
    charge_id: "c-1",
    admin_id: "negocio-1",
    amount: new Prisma.Decimal("100"),
    expires_at: new Date("2026-12-06T13:00:00Z"),
    status: "pending",
    pay_asset_code: null,
    pay_asset_issuer: null,
    pay_amount: null,
    pay_rate_mxn: null,
    pay_destination: null,
    pay_memo: null,
    pay_network: null,
    pay_payer_user_id: null,
    pay_status: null,
    admin: { wallet_address: `G${"B".repeat(55)}` },
    ...overrides,
  };
}

describe("lockPaymentIntent: quién puede pagar un cobro", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.user.findUnique.mockResolvedValue({
      user_id: "cliente-1",
      type: "user",
      status: "active",
    });
    prismaMock.charge.findUnique.mockResolvedValue(charge());
    prismaMock.charge.updateMany.mockResolvedValue({ count: 1 });
    checkDestination.mockResolvedValue("ok");
  });

  it("un cliente activo bloquea el pago y recibe destino y memo", async () => {
    const r = await lockPaymentIntent(token, "cliente-1", deps);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.intent.destination).toBe(`G${"B".repeat(55)}`);
      expect(r.intent.memo).toMatch(/^tonki-[0-9a-f]{16}$/);
    }
    expect(prismaMock.charge.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pay_payer_user_id: "cliente-1" }),
      })
    );
  });

  it("una cuenta de negocio o de mesero no puede pagar: 403", async () => {
    for (const type of ["admin", "staff"]) {
      prismaMock.user.findUnique.mockResolvedValue({
        user_id: "x",
        type,
        status: "active",
      });
      const r = await lockPaymentIntent(token, "x", deps);
      expect(r).toMatchObject({ ok: false, status: 403 });
    }
    expect(prismaMock.charge.updateMany).not.toHaveBeenCalled();
  });

  it("el dueño del cobro no puede pagárselo a sí mismo: 403", async () => {
    prismaMock.charge.findUnique.mockResolvedValue(charge({ admin_id: "cliente-1" }));
    const r = await lockPaymentIntent(token, "cliente-1", deps);
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(prismaMock.charge.updateMany).not.toHaveBeenCalled();
  });

  it("un cliente suspendido no puede pagar: 401", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      user_id: "cliente-1",
      type: "user",
      status: "suspended",
    });
    expect(await lockPaymentIntent(token, "cliente-1", deps)).toMatchObject({
      ok: false,
      status: 401,
    });
  });

  it("otro cliente no puede pagar un cobro que ya tomó alguien más: 409", async () => {
    prismaMock.charge.findUnique.mockResolvedValue(
      charge({ pay_payer_user_id: "otro-cliente", pay_status: "awaiting" })
    );
    expect(await lockPaymentIntent(token, "cliente-1", deps)).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(prismaMock.charge.updateMany).not.toHaveBeenCalled();
  });

  it("si dos clientes compiten, solo gana uno: el segundo recibe 409", async () => {
    prismaMock.charge.updateMany.mockResolvedValue({ count: 0 });
    expect(await lockPaymentIntent(token, "cliente-1", deps)).toMatchObject({
      ok: false,
      status: 409,
    });
  });

  it("un cobro ya pagado o acreditado no se vuelve a abrir: 409", async () => {
    prismaMock.charge.findUnique.mockResolvedValue(charge({ pay_status: "confirmed" }));
    expect(await lockPaymentIntent(token, "cliente-1", deps)).toMatchObject({ status: 409 });
    prismaMock.charge.findUnique.mockResolvedValue(charge({ status: "credited" }));
    expect(await lockPaymentIntent(token, "cliente-1", deps)).toMatchObject({ status: 409 });
  });

  it("un cobro vencido: 410; un token mal formado o inexistente: 404", async () => {
    prismaMock.charge.findUnique.mockResolvedValue(
      charge({ expires_at: new Date("2026-12-06T11:00:00Z") })
    );
    expect(await lockPaymentIntent(token, "cliente-1", deps)).toMatchObject({ status: 410 });
    expect(await lockPaymentIntent("corto", "cliente-1", deps)).toMatchObject({ status: 404 });
    prismaMock.charge.findUnique.mockResolvedValue(null);
    expect(await lockPaymentIntent(token, "cliente-1", deps)).toMatchObject({ status: 404 });
  });

  it("un negocio sin wallet válida no puede recibir: 409", async () => {
    prismaMock.charge.findUnique.mockResolvedValue(charge({ admin: { wallet_address: null } }));
    expect(await lockPaymentIntent(token, "cliente-1", deps)).toMatchObject({ status: 409 });
  });
});

describe("lockPaymentIntent: la wallet del negocio debe poder recibir", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.user.findUnique.mockResolvedValue({
      user_id: "cliente-1",
      type: "user",
      status: "active",
    });
    prismaMock.charge.findUnique.mockResolvedValue(charge());
    prismaMock.charge.updateMany.mockResolvedValue({ count: 1 });
  });

  it("si la cuenta no existe en la red responde 409 y no bloquea el cobro", async () => {
    checkDestination.mockResolvedValue("missing");
    const r = await lockPaymentIntent(token, "cliente-1", deps);
    expect(r).toEqual({
      ok: false,
      status: 409,
      error: "La wallet del negocio no está activa en la red. Avísale al negocio.",
    });
    expect(checkDestination).toHaveBeenCalledWith(
      expect.any(String),
      `G${"B".repeat(55)}`,
      expect.anything()
    );
    expect(prismaMock.charge.updateMany).not.toHaveBeenCalled();
  });

  it("sin línea de confianza del activo responde 409", async () => {
    checkDestination.mockResolvedValue("no_trustline");
    const r = await lockPaymentIntent(token, "cliente-1", deps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(409);
    expect(prismaMock.charge.updateMany).not.toHaveBeenCalled();
  });

  it("si Horizon no responde deja pagar (el settle verifica después)", async () => {
    checkDestination.mockResolvedValue("unavailable");
    const r = await lockPaymentIntent(token, "cliente-1", deps);
    expect(r.ok).toBe(true);
    expect(prismaMock.charge.updateMany).toHaveBeenCalled();
  });
});

describe("lockPaymentIntent: elegir el activo", () => {
  const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
  const lockedXlm = {
    pay_asset_code: "XLM",
    pay_asset_issuer: null,
    pay_amount: new Prisma.Decimal("50"),
    pay_rate_mxn: new Prisma.Decimal("2"),
    pay_destination: `G${"B".repeat(55)}`,
    pay_memo: "tonki-0123456789abcdef",
    pay_network: "testnet",
    pay_payer_user_id: "cliente-1",
    pay_status: "awaiting",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("PAYMENT_ASSETS", `native,USDC:${ISSUER}`);
    prismaMock.user.findUnique.mockResolvedValue({
      user_id: "cliente-1",
      type: "user",
      status: "active",
    });
    prismaMock.charge.findUnique.mockResolvedValue(charge());
    prismaMock.charge.updateMany.mockResolvedValue({ count: 1 });
    checkDestination.mockResolvedValue("ok");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("paga en USDC: bloquea USDC con su emisor y revisa la línea de confianza del negocio", async () => {
    const r = await lockPaymentIntent(token, "cliente-1", deps, "usdc");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.intent.asset).toEqual({ type: "credit_alphanum4", code: "USDC", issuer: ISSUER });
      expect(r.intent.asset_code).toBe("USDC");
    }
    expect(checkDestination).toHaveBeenCalledWith(
      expect.any(String),
      `G${"B".repeat(55)}`,
      expect.objectContaining({ code: "USDC" })
    );
    expect(prismaMock.charge.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pay_asset_code: "USDC", pay_asset_issuer: ISSUER }),
      })
    );
  });

  it("un activo no habilitado responde 400 sin tocar el cobro", async () => {
    const r = await lockPaymentIntent(token, "cliente-1", deps, "EURC");
    expect(r).toEqual({ ok: false, status: 400, error: "Ese medio de pago no está disponible." });
    expect(prismaMock.charge.findUnique).not.toHaveBeenCalled();
  });

  it("el mismo pagador sin pedir activo retoma su intent tal cual", async () => {
    prismaMock.charge.findUnique.mockResolvedValue(charge(lockedXlm));
    const r = await lockPaymentIntent(token, "cliente-1", deps);
    expect(r.ok && r.intent.memo).toBe("tonki-0123456789abcdef");
    expect(prismaMock.charge.updateMany).not.toHaveBeenCalled();
  });

  it("el mismo pagador cambia a USDC: recotiza su bloqueo, con memo nuevo", async () => {
    prismaMock.charge.findUnique.mockResolvedValue(charge(lockedXlm));
    const r = await lockPaymentIntent(token, "cliente-1", deps, "USDC");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.intent.asset_code).toBe("USDC");
      expect(r.intent.memo).not.toBe("tonki-0123456789abcdef");
    }
    expect(prismaMock.charge.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ pay_payer_user_id: "cliente-1", pay_status: "awaiting" }),
      })
    );
  });

  it("no cambia de activo mientras una carga de saldo (ramp) está en curso", async () => {
    prismaMock.charge.findUnique.mockResolvedValue(
      charge({ ...lockedXlm, ramp_order_id: "ord-1", ramp_order_state: "pending" })
    );
    const r = await lockPaymentIntent(token, "cliente-1", deps, "USDC");
    expect(r).toEqual({
      ok: false,
      status: 409,
      error: "Ya estás cargando saldo en XLM. Paga este cobro con XLM.",
    });
    expect(prismaMock.charge.updateMany).not.toHaveBeenCalled();
  });

  it("con la carga de saldo fallida sí deja cambiar", async () => {
    prismaMock.charge.findUnique.mockResolvedValue(
      charge({ ...lockedXlm, ramp_order_id: "ord-1", ramp_order_state: "failed" })
    );
    const r = await lockPaymentIntent(token, "cliente-1", deps, "USDC");
    expect(r.ok).toBe(true);
  });
});

describe("lockPaymentIntent: saldo del pagador antes de llamar a Pollar", () => {
  const WALLET = `G${"C".repeat(55)}`;
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.user.findUnique.mockResolvedValue({
      user_id: "cliente-1",
      type: "user",
      status: "active",
      wallet_address: WALLET,
    });
    prismaMock.charge.findUnique.mockResolvedValue(charge());
    prismaMock.charge.updateMany.mockResolvedValue({ count: 1 });
    checkDestination.mockResolvedValue("ok");
  });

  it("devuelve el intent con el saldo de la wallet contra el monto (100 MXN / 2 = 50 XLM)", async () => {
    const readPayer = vi.fn(async () => ({
      status: "ok" as const,
      account: { balances: [{ asset_type: "native", balance: "20" }] },
    }));
    const r = await lockPaymentIntent(token, "cliente-1", { ...deps, readPayer });
    expect(readPayer).toHaveBeenCalledWith(WALLET);
    expect(r.ok && r.intent.payer_funds).toEqual({
      asset_code: "XLM",
      amount: "50.0000000",
      available: "19.0000000",
      enough: false,
    });
  });
});
