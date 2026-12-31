import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  campaignLedgerEntry: { create: vi.fn(), aggregate: vi.fn() },
  campaign: { updateMany: vi.fn(), findUnique: vi.fn() },
}));
const prismaMock = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
  campaignLedgerEntry: { findUnique: vi.fn(), aggregate: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));

import { campaignDepositMemo, readCampaignDepositWallet, recordCampaignDeposit } from "./deposit";

const HASH = "a".repeat(64);
const WALLET = `G${"W".repeat(55)}`;
const ISSUER = "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56";
const verify = vi.fn();
const deps = { verify, wallet: WALLET, horizonUrl: "https://horizon-testnet.example" };
const D = (v: string) => new Prisma.Decimal(v);

function campaign(over: Record<string, unknown> = {}) {
  return {
    campaign_id: "cmp-1",
    budget_amount: D("100"),
    asset_code: "USDC",
    asset_issuer: ISSUER,
    network: "testnet",
    status: "awaiting_funding",
    ...over,
  };
}

describe("campaignDepositMemo", () => {
  it("es determinista, de 28 bytes y distinto por campaign", () => {
    const m = campaignDepositMemo("cmp-1");
    expect(m).toBe(campaignDepositMemo("cmp-1"));
    expect(m).toMatch(/^cmp-[0-9a-f]{24}$/);
    expect(Buffer.byteLength(m)).toBe(28);
    expect(m).not.toBe(campaignDepositMemo("cmp-2"));
  });
});

describe("readCampaignDepositWallet", () => {
  it("acepta una wallet G válida y rechaza lo demás", () => {
    expect(readCampaignDepositWallet({ CAMPAIGN_WALLET_ADDRESS: ` ${WALLET} ` })).toBe(WALLET);
    expect(readCampaignDepositWallet({ CAMPAIGN_WALLET_ADDRESS: "nope" })).toBeNull();
    expect(readCampaignDepositWallet({})).toBeNull();
  });
});

describe("recordCampaignDeposit", () => {
  let deposited: Prisma.Decimal;

  beforeEach(() => {
    vi.clearAllMocks();
    deposited = D("0");
    prismaMock.campaign.findFirst.mockResolvedValue(campaign());
    prismaMock.campaign.findUnique.mockResolvedValue({ status: "awaiting_funding" });
    prismaMock.campaignLedgerEntry.findUnique.mockResolvedValue(null);
    prismaMock.campaignLedgerEntry.aggregate.mockImplementation(async () => ({ _sum: { amount: deposited } }));
    prismaMock.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    tx.campaignLedgerEntry.create.mockImplementation(async ({ data }: { data: { amount: Prisma.Decimal } }) => {
      deposited = deposited.add(data.amount);
    });
    tx.campaignLedgerEntry.aggregate.mockImplementation(async () => ({ _sum: { amount: deposited } }));
    tx.campaign.updateMany.mockResolvedValue({ count: 1 });
    tx.campaign.findUnique.mockResolvedValue({ status: "awaiting_funding" });
    verify.mockResolvedValue({ ok: true, paid: D("40") });
  });

  it("verifica destino, memo y USDC del campaign, y guarda red y hash en el ledger", async () => {
    const r = await recordCampaignDeposit("negocio-1", "cmp-1", HASH.toUpperCase(), deps);
    expect(r).toMatchObject({ ok: true, recorded: true, amount: "40.0000000", tx_hash: HASH, network: "testnet", missing: "60.0000000" });
    expect(verify.mock.calls[0][1]).toMatchObject({
      hash: HASH,
      destination: WALLET,
      memo: campaignDepositMemo("cmp-1"),
      asset: { type: "credit_alphanum4", code: "USDC", issuer: ISSUER },
      payerAddress: null,
    });
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.campaignLedgerEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        campaign_id: "cmp-1",
        kind: "deposit",
        status: "confirmed",
        network: "testnet",
        tx_hash: HASH,
        asset_issuer: ISSUER,
        idempotency_key: `deposit:${HASH}`,
      }),
    });
    expect(tx.campaign.updateMany).not.toHaveBeenCalled();
  });

  it("al cubrir el presupuesto pasa a active (condicional a awaiting_funding)", async () => {
    deposited = D("60");
    prismaMock.campaign.findUnique.mockResolvedValue({ status: "active" });
    const r = await recordCampaignDeposit("negocio-1", "cmp-1", HASH, deps);
    expect(r).toMatchObject({ ok: true, deposited: "100.0000000", missing: "0.0000000", status: "active" });
    expect(tx.campaign.updateMany).toHaveBeenCalledWith({
      where: { campaign_id: "cmp-1", status: "awaiting_funding" },
      data: { status: "active" },
    });
  });

  it("misma transacción en el mismo campaign: idempotente, sin ir a la red", async () => {
    prismaMock.campaignLedgerEntry.findUnique.mockResolvedValue({ campaign_id: "cmp-1", amount: D("40") });
    deposited = D("40");
    const r = await recordCampaignDeposit("negocio-1", "cmp-1", HASH, deps);
    expect(r).toMatchObject({ ok: true, recorded: false, amount: "40.0000000" });
    expect(verify).not.toHaveBeenCalled();
    expect(tx.campaignLedgerEntry.create).not.toHaveBeenCalled();
  });

  it("transacción ya usada en otro campaign: 409", async () => {
    prismaMock.campaignLedgerEntry.findUnique.mockResolvedValue({ campaign_id: "cmp-otro", amount: D("40") });
    expect(await recordCampaignDeposit("negocio-1", "cmp-1", HASH, deps)).toMatchObject({ ok: false, status: 409 });
    expect(verify).not.toHaveBeenCalled();
  });

  it("carrera: el índice único gana y se responde como reintento", async () => {
    tx.campaignLedgerEntry.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "6" })
    );
    prismaMock.campaignLedgerEntry.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ campaign_id: "cmp-1", amount: D("40") });
    expect(await recordCampaignDeposit("negocio-1", "cmp-1", HASH, deps)).toMatchObject({ ok: true, recorded: false });
  });

  it("hash inválido: 400; campaign ajeno: 404; sin wallet: 503", async () => {
    expect(await recordCampaignDeposit("negocio-1", "cmp-1", "xyz", deps)).toMatchObject({ status: 400 });
    prismaMock.campaign.findFirst.mockResolvedValueOnce(null);
    expect(await recordCampaignDeposit("otro", "cmp-1", HASH, deps)).toMatchObject({ status: 404 });
    expect(await recordCampaignDeposit("negocio-1", "cmp-1", HASH, { ...deps, wallet: null })).toMatchObject({ status: 503 });
    expect(verify).not.toHaveBeenCalled();
  });

  it("solo filtra por negocio cuando hay adminId (el job pasa null)", async () => {
    await recordCampaignDeposit(null, "cmp-1", HASH, deps);
    expect(prismaMock.campaign.findFirst.mock.calls[0][0].where).toEqual({ campaign_id: "cmp-1" });
  });

  it("la conciliación lo cerró mientras se verificaba: 409 y no toca el ledger", async () => {
    tx.campaign.findUnique.mockResolvedValue({ status: "reconciled" });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await recordCampaignDeposit("negocio-1", "cmp-1", HASH, deps)).toMatchObject({ ok: false, status: 409 });
    expect(verify).toHaveBeenCalled();
    expect(tx.campaignLedgerEntry.create).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalled();
  });

  it("campaign cerrado no acepta depósitos", async () => {
    prismaMock.campaign.findFirst.mockResolvedValue(campaign({ status: "closed" }));
    expect(await recordCampaignDeposit("negocio-1", "cmp-1", HASH, deps)).toMatchObject({ ok: false, status: 409 });
  });

  it("red sin confirmar: 202 con retry; memo equivocado: 402", async () => {
    verify.mockResolvedValueOnce({ ok: false, reason: "not_found" });
    expect(await recordCampaignDeposit("negocio-1", "cmp-1", HASH, deps)).toMatchObject({ status: 202, retry: true });
    verify.mockResolvedValueOnce({ ok: false, reason: "memo_mismatch" });
    expect(await recordCampaignDeposit("negocio-1", "cmp-1", HASH, deps)).toMatchObject({ status: 402 });
    expect(tx.campaignLedgerEntry.create).not.toHaveBeenCalled();
  });
});
