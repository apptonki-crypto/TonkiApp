import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const prismaMock = vi.hoisted(() => ({
  campaign: { findUnique: vi.fn(), create: vi.fn() },
  establishment: { findFirst: vi.fn() },
  user: { findUnique: vi.fn() },
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { createCampaign } from "./create";
import { createCampaignSchema } from "./schemas";

const ISSUER = `G${"B".repeat(55)}`;
const WALLET = `G${"W".repeat(55)}`;
const NOW = new Date("2026-12-14T18:00:00Z");
const checkDestination = vi.fn();
const createAd = vi.fn();
const deps = { now: () => NOW, checkDestination, createAd };

const input = (over: Record<string, unknown> = {}) =>
  createCampaignSchema.parse({
    name: "Diciembre de cafés",
    budget_amount: "100",
    start_day: "2026-12-15",
    end_day: "2026-12-31",
    max_winners: 10,
    idempotency_key: "camp-abc-123",
    ...over,
  });

function row(over: Record<string, unknown> = {}) {
  return {
    campaign_id: "camp-1",
    establishment_id: "est-1",
    name: "Diciembre de cafés",
    budget_amount: new Prisma.Decimal("100"),
    asset_code: "USDC",
    asset_issuer: ISSUER,
    network: "testnet",
    start_day: "2026-12-15",
    end_day: "2026-12-31",
    criteria: "visits",
    max_winners: 10,
    min_qualified_visits: 1,
    merchant_wallet: WALLET,
    status: "awaiting_funding",
    idempotency_key: "camp-abc-123",
    created_at: NOW,
    establishment: { name: "Local 1" },
    blocked_reason: null,
    reconciliation: null,
    ledger_entries: [],
    ad_bookings: [],
    ...over,
  };
}

describe("createCampaign: presupuesto, emisor, fechas, tienda y reglas de pago", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CAMPAIGN_ASSET", `USDC:${ISSUER}`);
    prismaMock.campaign.findUnique.mockResolvedValue(null);
    prismaMock.establishment.findFirst.mockResolvedValue({ establishment_id: "est-1" });
    prismaMock.user.findUnique.mockResolvedValue({ wallet_address: WALLET });
    prismaMock.campaign.create.mockImplementation(async () => row());
    checkDestination.mockResolvedValue("ok");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("crea el campaign en awaiting_funding con el USDC y emisor de Tonki", async () => {
    const r = await createCampaign("negocio-1", input(), deps);
    expect(r).toMatchObject({ ok: true, created: true, ad: null });
    const data = prismaMock.campaign.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      admin_id: "negocio-1",
      establishment_id: "est-1",
      asset_code: "USDC",
      asset_issuer: ISSUER,
      status: "awaiting_funding",
      merchant_wallet: WALLET,
      criteria: "visits",
      idempotency_key: "camp-abc-123",
    });
    expect(data.budget_amount.toString()).toBe("100");
    expect(checkDestination.mock.calls[0][2]).toMatchObject({ code: "USDC", issuer: ISSUER });
  });

  it("rechaza un USDC de otro emisor en vez de corregirlo en silencio", async () => {
    const r = await createCampaign("negocio-1", input({ asset_issuer: `G${"Z".repeat(55)}` }), deps);
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(prismaMock.campaign.create).not.toHaveBeenCalled();
  });

  it("sin activo configurado: 503", async () => {
    vi.stubEnv("CAMPAIGN_ASSET", "");
    vi.stubEnv("PAYMENT_ASSETS", "native");
    expect(await createCampaign("negocio-1", input(), deps)).toMatchObject({ ok: false, status: 503 });
  });

  it.each([
    [{ start_day: "2026-12-13" }, "en el pasado"],
    [{ end_day: "2026-12-14" }, "antes del inicio"],
    [{ end_day: "2027-03-20" }, "máximo 90"],
    [{ start_day: "2027-04-01", end_day: "2027-04-02" }, "90 días adelante"],
  ])("fechas inválidas %o → 400 (%s)", async (over, msg) => {
    const r = await createCampaign("negocio-1", input(over), deps);
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(r.ok ? "" : r.error).toContain(msg);
  });

  it("pedir más visitas que días: 400", async () => {
    const r = await createCampaign("negocio-1", input({ end_day: "2026-12-16", min_qualified_visits: 3 }), deps);
    expect(r).toMatchObject({ ok: false, status: 400 });
  });

  it("presupuesto fuera de rango o que no alcanza 0.01 por ganador: 400", async () => {
    for (const over of [{ budget_amount: "0.5" }, { budget_amount: "1000001" }, { budget_amount: "5", max_winners: 1000 }]) {
      expect(await createCampaign("negocio-1", input(over), deps)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("local de otro negocio: 404; sin local: 409", async () => {
    prismaMock.establishment.findFirst.mockResolvedValue(null);
    expect(await createCampaign("negocio-1", input({ establishment_id: "est-x" }), deps)).toMatchObject({ status: 404 });
    expect(await createCampaign("negocio-1", input(), deps)).toMatchObject({ status: 409 });
  });

  it("la wallet del comercio sin línea de confianza USDC: 409", async () => {
    checkDestination.mockResolvedValue("no_trustline");
    expect(await createCampaign("negocio-1", input(), deps)).toMatchObject({ ok: false, status: 409 });
    expect(prismaMock.campaign.create).not.toHaveBeenCalled();
  });

  it("negocio sin wallet y sin merchant_wallet: 409", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ wallet_address: null });
    expect(await createCampaign("negocio-1", input(), deps)).toMatchObject({ ok: false, status: 409 });
  });
});

describe("createCampaign: idempotencia", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CAMPAIGN_ASSET", `USDC:${ISSUER}`);
    prismaMock.establishment.findFirst.mockResolvedValue({ establishment_id: "est-1" });
    prismaMock.user.findUnique.mockResolvedValue({ wallet_address: WALLET });
    checkDestination.mockResolvedValue("ok");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("repetir con la misma llave devuelve el mismo campaign sin crear otro", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue(row());
    expect(await createCampaign("negocio-1", input(), deps)).toMatchObject({ ok: true, created: false });
    expect(prismaMock.campaign.create).not.toHaveBeenCalled();
  });

  it("misma llave con otros datos: 409", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue(row());
    expect(await createCampaign("negocio-1", input({ budget_amount: "200" }), deps)).toMatchObject({ status: 409 });
  });

  it("dos a la vez: la que pierde (P2002) devuelve el campaign ganador", async () => {
    prismaMock.campaign.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(row());
    prismaMock.campaign.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "6" })
    );
    expect(await createCampaign("negocio-1", input(), deps)).toMatchObject({ ok: true, created: false });
  });
});

describe("createCampaign: cuota del anuncio separada del USDC de recompensas", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CAMPAIGN_ASSET", `USDC:${ISSUER}`);
    prismaMock.campaign.findUnique.mockResolvedValue(null);
    prismaMock.establishment.findFirst.mockResolvedValue({ establishment_id: "est-1" });
    prismaMock.user.findUnique.mockResolvedValue({ wallet_address: WALLET });
    prismaMock.campaign.create.mockImplementation(async () => row());
    checkDestination.mockResolvedValue("ok");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("el anuncio se reserva aparte, enlazado al campaign, con su propia llave y pago", async () => {
    createAd.mockResolvedValue({ ok: true, created: true, booking: { booking_id: "bk-1" }, intent: { memo: "tonki-x" } });
    prismaMock.campaign.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(
      row({
        ad_bookings: [
          {
            booking_id: "bk-1",
            start_day: "2026-12-15",
            end_day: "2026-12-17",
            amount: new Prisma.Decimal("3"),
            pay_asset_code: "XLM",
            status: "awaiting_payment",
            hold_expires_at: new Date(NOW.getTime() + 60_000),
          },
        ],
      })
    );
    const r = await createCampaign("negocio-1", input({ ad: { title: "2x1", end_day: "2026-12-17" } }), deps);
    expect(createAd).toHaveBeenCalledWith(
      "negocio-1",
      expect.objectContaining({ idempotency_key: "camp-abc-123-ad", establishment_id: "est-1", start_day: "2026-12-15" }),
      deps,
      { campaignId: "camp-1" }
    );
    // El presupuesto no cambia: la cuota no se le descuenta.
    expect(prismaMock.campaign.create.mock.calls[0][0].data.budget_amount.toString()).toBe("100");
    expect(r.ok && r.ad).toEqual({ ok: true, booking_id: "bk-1", intent: { memo: "tonki-x" } });
    expect(r.ok && r.campaign.funding.rewards).toMatchObject({ budget: "100.0000000", asset_code: "USDC", missing: "100.0000000" });
    expect(r.ok && r.campaign.funding.ad_fees).toEqual([
      expect.objectContaining({ booking_id: "bk-1", amount: "3.0000000", asset_code: "XLM" }),
    ]);
  });

  it("anuncio fuera de las fechas del campaign: 400 antes de crear nada", async () => {
    const r = await createCampaign("negocio-1", input({ ad: { title: "2x1", end_day: "2027-01-05" } }), deps);
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(prismaMock.campaign.create).not.toHaveBeenCalled();
  });

  it("si el anuncio falla, el campaign queda y el error del anuncio se reporta aparte", async () => {
    createAd.mockResolvedValue({ ok: false, status: 409, error: "Ya no hay lugar en esas fechas." });
    const r = await createCampaign("negocio-1", input({ ad: { title: "2x1" } }), deps);
    expect(r).toMatchObject({ ok: true, created: true, ad: { ok: false, status: 409 } });
  });
});
