import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("src/lib/db", () => ({ default: {} }));

import { campaignDepositMemo } from "./deposit";
import { handleDepositScanCron, scanCampaignDeposits } from "./deposit-scan";

const WALLET = `G${"W".repeat(55)}`;
const H1 = "1".repeat(64);
const H2 = "2".repeat(64);
const H3 = "3".repeat(64);

function payment(hash: string, memo: string | null, over: Record<string, unknown> = {}) {
  return {
    type: "payment",
    to: WALLET,
    asset_type: "credit_alphanum4",
    transaction_hash: hash,
    transaction: { successful: true, memo_type: memo === null ? "none" : "text", memo: memo ?? undefined },
    ...over,
  };
}

function horizon(records: unknown[], status = 200) {
  return vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ _embedded: { records } }), { status }));
}

describe("scanCampaignDeposits", () => {
  const record = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    record.mockResolvedValue({ ok: true, recorded: true });
  });

  it("registra solo pagos a la wallet con memo de un campaign que acepta fondeo", async () => {
    const fetchImpl = horizon([
      payment(H1, campaignDepositMemo("cmp-a")),
      payment(H1, campaignDepositMemo("cmp-a")), // otro pago de la misma tx: una vez
      payment(H2, campaignDepositMemo("cmp-cerrado")), // no está en la lista
      payment(H3, "tonki-otra-cosa"),
      payment("4".repeat(64), campaignDepositMemo("cmp-a"), { asset_type: "native" }),
      payment("5".repeat(64), campaignDepositMemo("cmp-a"), { to: `G${"X".repeat(55)}` }),
      payment("6".repeat(64), null),
    ]);
    const r = await scanCampaignDeposits({
      wallet: WALLET,
      horizonUrl: "https://h.example",
      fetchImpl,
      record,
      listCampaignIds: async () => ["cmp-a", "cmp-b"],
    });
    expect(r).toEqual({ scanned: 7, matched: 1, unmatched: 1, recorded: 1, already: 0, failed: 0 });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(null, "cmp-a", H1, { wallet: WALLET });
    expect(String(fetchImpl.mock.calls[0][0])).toContain(`/accounts/${WALLET}/payments?order=desc&limit=200&join=transactions`);
  });

  it("cuenta ya registrados y fallos sin cortar la corrida", async () => {
    record
      .mockResolvedValueOnce({ ok: true, recorded: false })
      .mockResolvedValueOnce({ ok: false, status: 402, error: "x" });
    const r = await scanCampaignDeposits({
      wallet: WALLET,
      horizonUrl: "https://h.example",
      fetchImpl: horizon([payment(H1, campaignDepositMemo("a")), payment(H2, campaignDepositMemo("b"))]),
      record,
      listCampaignIds: async () => ["a", "b"],
    });
    expect(r).toMatchObject({ matched: 2, recorded: 0, already: 1, failed: 1 });
  });

  it("wallet sin cuenta en la red (404): nada que revisar", async () => {
    const r = await scanCampaignDeposits({
      wallet: WALLET,
      horizonUrl: "https://h.example",
      fetchImpl: horizon([], 404),
      record,
      listCampaignIds: async () => [],
    });
    expect(r.scanned).toBe(0);
  });
});

describe("handleDepositScanCron", () => {
  beforeEach(() => {
    process.env.CRON_SECRET = "s".repeat(32);
  });

  it("sin CRON_SECRET: 503; secreto incorrecto: 401; sin wallet: 503", async () => {
    delete process.env.CRON_SECRET;
    expect((await handleDepositScanCron(new Request("http://x"), { wallet: WALLET })).status).toBe(503);
    process.env.CRON_SECRET = "s".repeat(32);
    const bad = new Request("http://x", { headers: { authorization: "Bearer nope" } });
    expect((await handleDepositScanCron(bad, { wallet: WALLET })).status).toBe(401);
    const good = new Request("http://x", { headers: { authorization: `Bearer ${"s".repeat(32)}` } });
    expect((await handleDepositScanCron(good, { wallet: null })).status).toBe(503);
  });
});
