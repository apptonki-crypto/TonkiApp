import { Keypair } from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const prismaMock = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
  campaign: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findMany: vi.fn(), update: vi.fn() },
  campaignLedgerEntry: {
    aggregate: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
    findMany: vi.fn(),
  },
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));
vi.mock("src/lib/campaigns/reconcile", () => ({ reconcileCampaign: vi.fn() }));

import type { BlendConfig } from "src/lib/blend/config";
import type { BlendPoolClient } from "src/lib/blend/pool";
import {
  fromStroops,
  readCampaignWalletSigner,
  runCampaignBlendJob,
  settlePendingBlendEntry,
  supplyCampaignToBlend,
  toStroops,
  withdrawCampaignFromBlend,
  type BlendDeps,
} from "./blend";
import { handleCampaignBlendCron } from "./blend-cron";

const D = (v: string) => new Prisma.Decimal(v);
const ISSUER = "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56";
const HASH = "b".repeat(64);
const NOW = new Date("2027-01-10T18:00:00Z");
const config: BlendConfig = {
  networkPassphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://rpc.example",
  horizonUrl: "https://horizon.example",
  poolId: "CPOOL",
  usdcContractId: "CUSDC",
  usdcIssuer: ISSUER,
  backstopId: "CBACKSTOP",
  faucetUrl: null,
};

function fakeClient(over: Partial<BlendPoolClient> = {}): BlendPoolClient {
  return {
    wallet: "GTONKI",
    readBRate: vi.fn(async () => BigInt(1_100_000_000_000)), // 1.1
    buildSubmit: vi.fn(async () => ({ hash: HASH, envelope: "XDR" })),
    send: vi.fn(async () => "sent" as const),
    outcome: vi.fn(async () => ({ status: "success" as const, event: { tokens: BigInt(1_000_000_000), bTokens: BigInt(909_090_909) } })),
    existsOnHorizon: vi.fn(async () => false),
    ...over,
  };
}

const reconcile = vi.fn();
const makeDeps = (client = fakeClient()): BlendDeps => ({
  client,
  config,
  now: () => NOW,
  sleep: async () => {},
  waitAttempts: 2,
  reconcile,
});

function campaign(over: Record<string, unknown> = {}) {
  return {
    campaign_id: "cmp-1",
    status: "active",
    end_day: "2027-01-20",
    asset_code: "USDC",
    asset_issuer: ISSUER,
    network: "testnet",
    blend_b_tokens: null,
    ...over,
  };
}

const PENDING_ROW = { entry_id: "e-1", campaign_id: "cmp-1", kind: "supply", tx_hash: HASH, created_at: NOW };

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock));
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.campaign.findUnique.mockResolvedValue(campaign());
  prismaMock.campaign.findUniqueOrThrow.mockResolvedValue(campaign({ blend_b_tokens: D("90.9090909") }));
  prismaMock.campaignLedgerEntry.aggregate.mockResolvedValue({ _sum: { amount: D("100") } });
  prismaMock.campaignLedgerEntry.count.mockResolvedValue(0);
  prismaMock.campaignLedgerEntry.create.mockImplementation(async ({ data }: { data: { kind: string } }) => ({ ...PENDING_ROW, kind: data.kind }));
  prismaMock.campaignLedgerEntry.updateMany.mockResolvedValue({ count: 1 });
});

describe("toStroops / fromStroops", () => {
  it("convierte a 7 decimales y redondea hacia abajo", () => {
    expect(toStroops(D("100"))).toBe(BigInt(1_000_000_000));
    expect(toStroops(D("0.00000019"))).toBe(BigInt(1));
    expect(fromStroops(BigInt(919_769_287)).toFixed(7)).toBe("91.9769287");
  });
});

describe("readCampaignWalletSigner", () => {
  const kp = Keypair.random();
  it("solo firma si el secreto corresponde a CAMPAIGN_WALLET_ADDRESS", () => {
    expect(readCampaignWalletSigner({ CAMPAIGN_WALLET_ADDRESS: kp.publicKey(), CAMPAIGN_WALLET_SECRET: kp.secret() })?.publicKey()).toBe(kp.publicKey());
    expect(readCampaignWalletSigner({ CAMPAIGN_WALLET_ADDRESS: Keypair.random().publicKey(), CAMPAIGN_WALLET_SECRET: kp.secret() })).toBeNull();
    expect(readCampaignWalletSigner({ CAMPAIGN_WALLET_ADDRESS: kp.publicKey(), CAMPAIGN_WALLET_SECRET: "nope" })).toBeNull();
    expect(readCampaignWalletSigner({ CAMPAIGN_WALLET_ADDRESS: kp.publicKey() })).toBeNull();
  });
});

describe("supplyCampaignToBlend", () => {
  it("deposita el principal y guarda la posición con los bTokens del evento", async () => {
    const deps = makeDeps();
    const r = await supplyCampaignToBlend("cmp-1", deps);
    expect(r).toEqual({ ok: true, action: "supplied", tx_hash: HASH, amount: "100.0000000", b_tokens: "90.9090909" });
    expect(deps.client.buildSubmit).toHaveBeenCalledWith("supply", BigInt(1_000_000_000));
    const pending = prismaMock.campaignLedgerEntry.create.mock.calls[0][0].data;
    expect(pending).toMatchObject({ kind: "supply", status: "pending", tx_hash: HASH, idempotency_key: `supply:${HASH}` });
    expect(pending.amount.toString()).toBe("-100");
    const confirmed = prismaMock.campaignLedgerEntry.updateMany.mock.calls[0][0];
    expect(confirmed.where).toEqual({ entry_id: "e-1", status: "pending" });
    expect(confirmed.data.amount.toString()).toBe("-100");
    expect(prismaMock.campaign.update.mock.calls[0][0].data).toMatchObject({ blend_pool_id: "CPOOL", blend_position_id: "GTONKI" });
    expect(prismaMock.campaign.update.mock.calls[0][0].data.blend_b_tokens.toFixed(7)).toBe("90.9090909");
    expect(reconcile).not.toHaveBeenCalled();
  });

  it.each([
    ["no activo", campaign({ status: "awaiting_funding" })],
    ["terminado", campaign({ end_day: "2027-01-09" })],
    ["otro USDC", campaign({ asset_issuer: "GOTRO" })],
  ])("no hace nada si el campaign está %s", async (_label, c) => {
    prismaMock.campaign.findUnique.mockResolvedValue(c);
    const deps = makeDeps();
    const r = await supplyCampaignToBlend("cmp-1", deps);
    expect(r).toMatchObject({ ok: true, action: "skipped" });
    expect(deps.client.buildSubmit).not.toHaveBeenCalled();
  });

  it("con un supply ya hecho no simula nada", async () => {
    prismaMock.campaignLedgerEntry.count.mockResolvedValue(1);
    const deps = makeDeps();
    const r = await supplyCampaignToBlend("cmp-1", deps);
    expect(r).toEqual({ ok: true, action: "skipped", reason: "El campaign ya tiene su supply." });
    expect(deps.client.buildSubmit).not.toHaveBeenCalled();
  });

  it("no envía si otra corrida dejó el supply mientras se armaba (revisado bajo el candado)", async () => {
    prismaMock.campaignLedgerEntry.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    const deps = makeDeps();
    const r = await supplyCampaignToBlend("cmp-1", deps);
    expect(r).toEqual({ ok: true, action: "skipped", reason: "El campaign ya tiene su supply." });
    expect(deps.client.buildSubmit).toHaveBeenCalled();
    expect(prismaMock.campaignLedgerEntry.create).not.toHaveBeenCalled();
    expect(deps.client.send).not.toHaveBeenCalled();
  });

  it("si la simulación falla no guarda ni envía", async () => {
    const deps = makeDeps(fakeClient({ buildSubmit: vi.fn(async () => Promise.reject(new Error("HostError #10"))) }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await supplyCampaignToBlend("cmp-1", deps)).toMatchObject({ ok: false, status: 502 });
    expect(prismaMock.campaignLedgerEntry.create).not.toHaveBeenCalled();
    expect(deps.client.send).not.toHaveBeenCalled();
  });

  it("sin depósitos confirmados no hace supply", async () => {
    prismaMock.campaignLedgerEntry.aggregate.mockResolvedValue({ _sum: { amount: null } });
    const deps = makeDeps();
    expect(await supplyCampaignToBlend("cmp-1", deps)).toMatchObject({ action: "skipped" });
    expect(deps.client.buildSubmit).not.toHaveBeenCalled();
  });

  it("si la red lo rechaza, la fila queda failed", async () => {
    const deps = makeDeps(fakeClient({ send: vi.fn(async () => "rejected" as const) }));
    const r = await supplyCampaignToBlend("cmp-1", deps);
    expect(r).toMatchObject({ ok: false, status: 502 });
    expect(prismaMock.campaignLedgerEntry.updateMany.mock.calls[0][0].data.status).toBe("failed");
  });

  it("si no se confirma a tiempo, queda pending para la siguiente corrida", async () => {
    const deps = makeDeps(fakeClient({ outcome: vi.fn(async () => ({ status: "not_found" as const })) }));
    expect(await supplyCampaignToBlend("cmp-1", deps)).toEqual({ ok: true, action: "pending", tx_hash: HASH });
    expect(prismaMock.campaignLedgerEntry.updateMany).not.toHaveBeenCalled();
  });
});

describe("withdrawCampaignFromBlend", () => {
  const ended = () => campaign({ status: "closed", end_day: "2027-01-09", blend_b_tokens: D("90.9090909") });

  it("retira solo los bTokens del campaign, registra lo recibido y el rendimiento, y concilia", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue(ended());
    const client = fakeClient({
      outcome: vi.fn(async () => ({ status: "success" as const, event: { tokens: BigInt(999_999_999), bTokens: BigInt(909_090_909) } })),
    });
    const deps = makeDeps(client);
    const r = await withdrawCampaignFromBlend("cmp-1", deps);
    // 909090909 × 1.1 = 999999999.9 → 999999999 (hacia abajo).
    expect(client.buildSubmit).toHaveBeenCalledWith("withdraw", BigInt(999_999_999));
    expect(r).toMatchObject({ ok: true, action: "withdrawn", amount: "99.9999999" });
    const pending = prismaMock.campaignLedgerEntry.create.mock.calls[0][0].data;
    expect(pending).toMatchObject({ kind: "withdraw", status: "pending", idempotency_key: `withdraw:${HASH}` });
    expect(pending.amount.toFixed(7)).toBe("99.9999999");
    const yieldRow = prismaMock.campaignLedgerEntry.create.mock.calls[1][0].data;
    expect(yieldRow).toMatchObject({ kind: "realized_yield", status: "confirmed", idempotency_key: "realized_yield:cmp-1" });
    expect(yieldRow.amount.toFixed(7)).toBe("-0.0000001"); // 99.9999999 recibido − 100 suministrado
    expect(prismaMock.campaign.update.mock.calls[0][0].data.blend_b_tokens.toString()).toBe("0");
    expect(reconcile).toHaveBeenCalledWith("cmp-1");
  });

  it.each([
    ["no ha terminado", campaign({ end_day: "2027-01-10", blend_b_tokens: D("1") })],
    ["sin posición", campaign({ status: "closed", end_day: "2027-01-09" })],
    ["ya conciliado", campaign({ status: "reconciled", end_day: "2027-01-09", blend_b_tokens: D("1") })],
  ])("no hace nada si %s", async (_label, c) => {
    prismaMock.campaign.findUnique.mockResolvedValue(c);
    const deps = makeDeps();
    expect(await withdrawCampaignFromBlend("cmp-1", deps)).toMatchObject({ ok: true, action: "skipped" });
    expect(deps.client.buildSubmit).not.toHaveBeenCalled();
  });

  it("no envía un segundo withdraw", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue(ended());
    prismaMock.campaignLedgerEntry.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    const deps = makeDeps();
    expect(await withdrawCampaignFromBlend("cmp-1", deps)).toMatchObject({ action: "skipped", reason: "El campaign ya tiene su withdraw." });
    expect(deps.client.send).not.toHaveBeenCalled();
  });
});

describe("settlePendingBlendEntry", () => {
  it("confirma con el evento si la transacción salió bien", async () => {
    expect(await settlePendingBlendEntry(PENDING_ROW, makeDeps())).toBe("confirmed");
    expect(prismaMock.campaignLedgerEntry.updateMany.mock.calls[0][0].data.status).toBe("confirmed");
  });

  it("marca failed si falló en la red", async () => {
    const deps = makeDeps(fakeClient({ outcome: vi.fn(async () => ({ status: "failed" as const })) }));
    expect(await settlePendingBlendEntry(PENDING_ROW, deps)).toBe("failed");
  });

  it("espera mientras esté en gracia; después decide con Horizon", async () => {
    const notFound = vi.fn(async () => ({ status: "not_found" as const }));
    expect(await settlePendingBlendEntry(PENDING_ROW, makeDeps(fakeClient({ outcome: notFound })))).toBe("pending");

    const old = { ...PENDING_ROW, created_at: new Date(NOW.getTime() - 10 * 60_000) };
    expect(await settlePendingBlendEntry(old, makeDeps(fakeClient({ outcome: notFound })))).toBe("failed");

    const known = fakeClient({ outcome: notFound, existsOnHorizon: vi.fn(async () => true) });
    prismaMock.campaignLedgerEntry.updateMany.mockClear();
    expect(await settlePendingBlendEntry(old, makeDeps(known))).toBe("pending");
    expect(prismaMock.campaignLedgerEntry.updateMany).not.toHaveBeenCalled();
  });

  it("nunca reenvía", async () => {
    const deps = makeDeps();
    await settlePendingBlendEntry(PENDING_ROW, deps);
    expect(deps.client.send).not.toHaveBeenCalled();
    expect(deps.client.buildSubmit).not.toHaveBeenCalled();
  });
});

describe("runCampaignBlendJob", () => {
  it("termina pendientes y luego hace supply y withdraw, contando cada cosa", async () => {
    prismaMock.campaignLedgerEntry.findMany.mockResolvedValue([PENDING_ROW]);
    prismaMock.campaign.findMany.mockResolvedValueOnce([{ campaign_id: "cmp-1" }]).mockResolvedValueOnce([{ campaign_id: "cmp-2" }]);
    prismaMock.campaign.findUnique
      .mockResolvedValueOnce(campaign())
      .mockResolvedValueOnce(campaign())
      .mockResolvedValueOnce(campaign({ campaign_id: "cmp-2", status: "closed", end_day: "2027-01-01", blend_b_tokens: D("90.9090909") }))
      .mockResolvedValueOnce(campaign({ campaign_id: "cmp-2", status: "closed", end_day: "2027-01-01", blend_b_tokens: D("90.9090909") }));
    const r = await runCampaignBlendJob(makeDeps());
    expect(r).toEqual({ pending: { confirmed: 1, failed: 0, still_pending: 0 }, supplied: 1, withdrawn: 1, skipped: 0, errors: 0 });
  });
});

describe("handleCampaignBlendCron", () => {
  const SECRET = "secreto-de-prueba-largo";
  const req = (token?: string) =>
    new Request("http://x/api/internal/campaigns/blend", { headers: token ? { authorization: `Bearer ${token}` } : {} });

  const previous = process.env.CRON_SECRET;
  afterEach(() => {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  });
  beforeEach(() => {
    process.env.CRON_SECRET = SECRET;
    prismaMock.campaignLedgerEntry.findMany.mockResolvedValue([]);
    prismaMock.campaign.findMany.mockResolvedValue([]);
  });

  it("401 sin el secreto, 503 sin firma, 200 con todo", async () => {
    expect((await handleCampaignBlendCron(req("otro"), makeDeps())).status).toBe(401);
    expect((await handleCampaignBlendCron(req(SECRET), null)).status).toBe(503);
    expect((await handleCampaignBlendCron(req(SECRET), makeDeps())).status).toBe(200);
  });
});
