import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const prismaMock = vi.hoisted(() => ({
  membership: { create: vi.fn() },
  user: { findUnique: vi.fn(async () => ({ wallet_address: null })) },
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { lockMembershipIntent } from "./intent";

const WALLET = `G${"D".repeat(55)}`;
const checkDestination = vi.fn();
const deps = {
  now: () => new Date("2026-12-06T12:00:00Z"),
  readRate: async () => new Prisma.Decimal("4"),
  checkDestination,
};

describe("lockMembershipIntent: la wallet de Tonki debe poder recibir", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MEMBERSHIP_WALLET_ADDRESS", WALLET);
    vi.stubEnv("PAYMENT_ASSET", "native");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("wallet activa: crea la membresía pendiente y devuelve el intent", async () => {
    checkDestination.mockResolvedValue("ok");
    const r = await lockMembershipIntent("negocio-1", deps);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.intent.destination).toBe(WALLET);
    expect(prismaMock.membership.create).toHaveBeenCalledOnce();
  });

  it("wallet que no existe en la red: 503 genérico, log para el operador, nada en la base", async () => {
    checkDestination.mockResolvedValue("missing");
    const r = await lockMembershipIntent("negocio-1", deps);
    expect(r).toEqual({
      ok: false,
      status: 503,
      error: "La membresía no está disponible por ahora.",
    });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(WALLET));
    expect(prismaMock.membership.create).not.toHaveBeenCalled();
  });

  it("Horizon sin respuesta: deja pagar (el settle verifica después)", async () => {
    checkDestination.mockResolvedValue("unavailable");
    const r = await lockMembershipIntent("negocio-1", deps);
    expect(r.ok).toBe(true);
  });
});

describe("lockMembershipIntent: elegir el activo", () => {
  const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MEMBERSHIP_WALLET_ADDRESS", WALLET);
    vi.stubEnv("PAYMENT_ASSETS", `native,USDC:${ISSUER}`);
    checkDestination.mockResolvedValue("ok");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("guarda la membresía en USDC con su emisor", async () => {
    const r = await lockMembershipIntent("negocio-1", deps, "USDC");
    expect(r.ok && r.intent.asset_code).toBe("USDC");
    expect(prismaMock.membership.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ pay_asset_code: "USDC", pay_asset_issuer: ISSUER }),
    });
  });

  it("un activo no habilitado responde 400", async () => {
    const r = await lockMembershipIntent("negocio-1", deps, "EURC");
    expect(r).toEqual({ ok: false, status: 400, error: "Ese medio de pago no está disponible." });
    expect(prismaMock.membership.create).not.toHaveBeenCalled();
  });
});
