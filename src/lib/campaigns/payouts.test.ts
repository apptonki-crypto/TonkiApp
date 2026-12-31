import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const prismaMock = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
  campaign: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  campaignPayout: { createMany: vi.fn(), updateMany: vi.fn(), count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
  campaignLedgerEntry: { create: vi.fn() },
}));
vi.mock("src/lib/db", () => ({ default: prismaMock }));
const auth = vi.hoisted(() => ({ assertDistributionAuthorized: vi.fn() }));
vi.mock("src/lib/campaigns/distribution", () => auth);

import {
  PAYOUTS_PER_RUN,
  PAYOUT_EXPIRED_AFTER_MS,
  listCampaignPayouts,
  prepareCampaignPayouts,
  runCampaignPayoutJob,
  sendPayout,
  settleSentPayout,
  type PayoutSender,
} from "./payouts";
import { handleCampaignPayoutCron } from "./payouts-cron";

const D = (v: string) => new Prisma.Decimal(v);
const ISSUER = "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56";
const HASH = "c".repeat(64);
const NOW = new Date("2027-01-12T18:00:00Z");

function fakeSender(over: Partial<PayoutSender> = {}): PayoutSender {
  return {
    wallet: "GTONKI",
    checkDestination: vi.fn(async () => "ok" as const),
    build: vi.fn(async () => ({ hash: HASH, envelope: "XDR" })),
    submit: vi.fn(async () => ({ result: "success" as const })),
    lookup: vi.fn(async () => "success" as const),
    latestLedgerClosedAt: vi.fn(async () => NOW),
    ...over,
  };
}
const deps = (sender = fakeSender()) => ({ sender, now: () => NOW });

const ROW = {
  payout_id: "p-1",
  campaign_id: "cmp-1",
  recipient_type: "customer",
  wallet_address: "GCLIENTE",
  amount: D("12.5"),
  asset_code: "USDC",
  asset_issuer: ISSUER,
  tx_hash: null as string | null,
  updated_at: NOW,
};

function approvedCampaign(over: Record<string, unknown> = {}) {
  return {
    status: "approved",
    merchant_wallet: "GCOMERCIO",
    asset_code: "USDC",
    asset_issuer: ISSUER,
    reconciliation: { actual_amount: D("100.5") },
    snapshot: {
      snapshot_id: "s-1",
      merchant_amount: D("0.5"),
      entries: [
        { entry_id: "e-1", user_id: "u-1", wallet_address: "GA", amount: D("60") },
        { entry_id: "e-2", user_id: "u-2", wallet_address: "GB", amount: D("40") },
        { entry_id: "e-3", user_id: "u-3", wallet_address: "GC", amount: D("0") },
      ],
    },
    _count: { payouts: 0 },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock));
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.campaign.findUniqueOrThrow.mockResolvedValue({ network: "testnet" });
  prismaMock.campaignPayout.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.campaignPayout.count.mockResolvedValue(0);
  prismaMock.campaign.updateMany.mockResolvedValue({ count: 1 });
  auth.assertDistributionAuthorized.mockResolvedValue({ ok: true, snapshotId: "s-1" });
});

describe("prepareCampaignPayouts", () => {
  it("crea un pago por cliente con monto y uno para el comercio", async () => {
    prismaMock.campaign.findUniqueOrThrow.mockResolvedValue(approvedCampaign());
    expect(await prepareCampaignPayouts("cmp-1")).toEqual({ ok: true, created: 3, existing: 0, paid: false });
    const rows = prismaMock.campaignPayout.createMany.mock.calls[0][0].data;
    expect(rows.map((r: { idempotency_key: string }) => r.idempotency_key)).toEqual([
      "payout:customer:e-1",
      "payout:customer:e-2",
      "payout:merchant:cmp-1",
    ]);
    expect(rows[2]).toMatchObject({ recipient_type: "merchant", wallet_address: "GCOMERCIO", status: "pending" });
  });

  it("es idempotente: con pagos ya creados no crea más", async () => {
    prismaMock.campaign.findUniqueOrThrow.mockResolvedValue(approvedCampaign({ _count: { payouts: 3 } }));
    expect(await prepareCampaignPayouts("cmp-1")).toEqual({ ok: true, created: 0, existing: 3, paid: false });
    expect(prismaMock.campaignPayout.createMany).not.toHaveBeenCalled();
  });

  it("no reparte más de lo retirado", async () => {
    prismaMock.campaign.findUniqueOrThrow.mockResolvedValue(approvedCampaign({ reconciliation: { actual_amount: D("100") } }));
    expect(await prepareCampaignPayouts("cmp-1")).toMatchObject({ ok: false, status: 409 });
    expect(prismaMock.campaignPayout.createMany).not.toHaveBeenCalled();
  });

  it("sin la autorización de distribución no hace nada", async () => {
    auth.assertDistributionAuthorized.mockResolvedValue({ ok: false, status: 409, error: "Distribución no autorizada: x" });
    expect(await prepareCampaignPayouts("cmp-1")).toMatchObject({ ok: false, status: 409 });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("sin nada que pagar, pasa a paid", async () => {
    prismaMock.campaign.findUniqueOrThrow.mockResolvedValue(
      approvedCampaign({ snapshot: { snapshot_id: "s-1", merchant_amount: D("0"), entries: [] } })
    );
    expect(await prepareCampaignPayouts("cmp-1")).toEqual({ ok: true, created: 0, existing: 0, paid: true });
    expect(prismaMock.campaign.update.mock.calls[0][0].data).toEqual({ status: "paid" });
  });
});

describe("sendPayout", () => {
  it("lo toma, lo envía, lo confirma, escribe el ledger y cierra el campaign", async () => {
    const sender = fakeSender();
    expect(await sendPayout(ROW, deps(sender))).toEqual({ result: "confirmed" });
    expect(sender.build).toHaveBeenCalledWith({ destination: "GCLIENTE", amount: "12.5000000", asset: { code: "USDC", issuer: ISSUER }, memo: "Tonki recompensa" });
    const [take, confirm] = prismaMock.campaignPayout.updateMany.mock.calls.map((c) => c[0]);
    expect(take.where).toEqual({ payout_id: "p-1", status: "pending", tx_hash: null });
    expect(take.data).toMatchObject({ status: "sent", tx_hash: HASH });
    expect(confirm.where).toEqual({ payout_id: "p-1", status: "sent", tx_hash: HASH });
    const ledger = prismaMock.campaignLedgerEntry.create.mock.calls[0][0].data;
    expect(ledger).toMatchObject({ kind: "payout_customer", tx_hash: HASH, status: "confirmed", idempotency_key: "payout:p-1" });
    expect(ledger.amount.toString()).toBe("-12.5");
    expect(prismaMock.campaign.updateMany.mock.calls[0][0]).toEqual({ where: { campaign_id: "cmp-1", status: "approved" }, data: { status: "paid" } });
  });

  it("si otra corrida ya lo tomó, no envía", async () => {
    prismaMock.campaignPayout.updateMany.mockResolvedValueOnce({ count: 0 });
    const sender = fakeSender();
    expect(await sendPayout(ROW, deps(sender))).toEqual({ result: "taken" });
    expect(sender.submit).not.toHaveBeenCalled();
  });

  it("sin línea de confianza no firma ni envía; queda pending con el motivo", async () => {
    const sender = fakeSender({ checkDestination: vi.fn(async () => "no_trustline" as const) });
    expect(await sendPayout(ROW, deps(sender))).toMatchObject({ result: "blocked" });
    expect(sender.build).not.toHaveBeenCalled();
    const { where, data } = prismaMock.campaignPayout.updateMany.mock.calls[0][0];
    expect(where).toEqual({ payout_id: "p-1", status: "pending" });
    expect(data.last_error).toMatch(/línea de confianza/);
    expect(data.attempts).toEqual({ increment: 1 });
  });

  it("resultado desconocido: queda sent (no se reintenta a ciegas)", async () => {
    const sender = fakeSender({ submit: vi.fn(async () => ({ result: "unknown" as const, error: "timeout" })) });
    expect(await sendPayout(ROW, deps(sender))).toEqual({ result: "sent", detail: "timeout" });
    expect(prismaMock.campaignLedgerEntry.create).not.toHaveBeenCalled();
  });
});

describe("settleSentPayout", () => {
  const sent = { ...ROW, tx_hash: HASH };

  it("en la red con éxito → confirmed", async () => {
    expect(await settleSentPayout(sent, deps())).toBe("confirmed");
    expect(prismaMock.campaignLedgerEntry.create).toHaveBeenCalledTimes(1);
  });

  it("falló en un ledger → vuelve a pending sin hash", async () => {
    expect(await settleSentPayout(sent, deps(fakeSender({ lookup: vi.fn(async () => "failed" as const) })))).toBe("released");
    expect(prismaMock.campaignPayout.updateMany.mock.calls[0][0].data).toMatchObject({ status: "pending", tx_hash: null });
  });

  it("no aparece: espera hasta que venza; vencida → pending", async () => {
    const notFound = fakeSender({ lookup: vi.fn(async () => "not_found" as const) });
    expect(await settleSentPayout(sent, deps(notFound))).toBe("waiting");
    expect(prismaMock.campaignPayout.updateMany).not.toHaveBeenCalled();
    const old = { ...sent, updated_at: new Date(NOW.getTime() - PAYOUT_EXPIRED_AFTER_MS - 1) };
    expect(await settleSentPayout(old, deps(notFound))).toBe("released");
  });

  describe("vencida según el reloj local", () => {
    const old = { ...sent, updated_at: new Date(NOW.getTime() - PAYOUT_EXPIRED_AFTER_MS - 60_000) };
    const expiredAt = old.updated_at.getTime() + PAYOUT_EXPIRED_AFTER_MS;

    it("con Horizon atrasado sigue sent: pudo entrar y no verse", async () => {
      const sender = fakeSender({
        lookup: vi.fn(async () => "not_found" as const),
        latestLedgerClosedAt: vi.fn(async () => new Date(expiredAt - 1)),
      });
      expect(await settleSentPayout(old, deps(sender))).toBe("waiting");
      expect(prismaMock.campaignPayout.updateMany).not.toHaveBeenCalled();
    });

    it("si Horizon la ingirió entre las dos búsquedas, la confirma y no la libera", async () => {
      const lookup = vi.fn<PayoutSender["lookup"]>().mockResolvedValueOnce("not_found").mockResolvedValueOnce("success");
      expect(await settleSentPayout(old, deps(fakeSender({ lookup })))).toBe("confirmed");
      expect(prismaMock.campaignPayout.updateMany).toHaveBeenCalledTimes(1);
      expect(prismaMock.campaignPayout.updateMany.mock.calls[0][0].data.status).toBe("confirmed");
    });

    it("si no se puede leer el último ledger, no la libera", async () => {
      const sender = fakeSender({
        lookup: vi.fn(async () => "not_found" as const),
        latestLedgerClosedAt: vi.fn(async () => Promise.reject(new Error("503"))),
      });
      await expect(settleSentPayout(old, deps(sender))).rejects.toThrow("503");
      expect(prismaMock.campaignPayout.updateMany).not.toHaveBeenCalled();
    });
  });

  it("nunca reenvía", async () => {
    const sender = fakeSender({ lookup: vi.fn(async () => "not_found" as const) });
    await settleSentPayout(sent, deps(sender));
    expect(sender.build).not.toHaveBeenCalled();
    expect(sender.submit).not.toHaveBeenCalled();
  });
});

describe("runCampaignPayoutJob", () => {
  it("no paga si el pago ya no coincide con el snapshot", async () => {
    prismaMock.campaignPayout.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([ROW]);
    prismaMock.campaign.findMany.mockResolvedValue([]);
    prismaMock.campaignPayout.findUnique.mockResolvedValue({
      recipient_type: "customer",
      wallet_address: "GCLIENTE",
      amount: D("12.5"),
      snapshot_entry: { wallet_address: "GCLIENTE", amount: D("10") },
      campaign: { merchant_wallet: "GCOMERCIO", snapshot: { merchant_amount: D("0") } },
    });
    const sender = fakeSender();
    const r = await runCampaignPayoutJob(deps(sender));
    expect(r.blocked).toBe(1);
    expect(sender.build).not.toHaveBeenCalled();
  });

  describe("más bloqueados que lugares en el lote", () => {
    type Fake = typeof ROW & { status: string; attempts: number; n: number };
    let rows: Fake[];

    beforeEach(() => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation(() => {});
      // Los bloqueados son más antiguos; el pagable está al final de la fila.
      rows = Array.from({ length: PAYOUTS_PER_RUN + 2 }, (_, n) => ({
        ...ROW, payout_id: `p-${n}`, campaign_id: "cmp-malo", wallet_address: "GMALA", status: "pending", attempts: 0, n,
      }));
      Object.assign(rows[rows.length - 1], { campaign_id: "cmp-bueno", wallet_address: "GBUENA" });

      prismaMock.campaign.findMany.mockResolvedValue([]);
      prismaMock.campaignPayout.findMany.mockImplementation(async ({ where, orderBy, take }) => {
        const found = rows.filter((r) => r.status === where.status);
        if (orderBy) {
          expect(orderBy).toEqual([{ attempts: "asc" }, { created_at: "asc" }]);
          found.sort((a, b) => a.attempts - b.attempts || a.n - b.n);
        }
        return found.slice(0, take).map((r) => ({ ...r }));
      });
      prismaMock.campaignPayout.updateMany.mockImplementation(async ({ where, data }) => {
        const row = rows.find((r) => r.payout_id === where.payout_id && r.status === where.status);
        if (!row) return { count: 0 };
        const { attempts, ...rest } = data;
        Object.assign(row, rest);
        if (attempts) row.attempts += attempts.increment;
        return { count: 1 };
      });
      prismaMock.campaignPayout.findUnique.mockImplementation(async ({ where }) => {
        const row = rows.find((r) => r.payout_id === where.payout_id)!;
        return { ...row, snapshot_entry: { wallet_address: row.wallet_address, amount: row.amount }, campaign: { merchant_wallet: "GCOMERCIO", snapshot: null } };
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      prismaMock.campaignPayout.findMany.mockReset();
      prismaMock.campaignPayout.findUnique.mockReset();
    });

    const checkIf = (bad: () => Promise<"no_trustline" | "unavailable">) =>
      fakeSender({ checkDestination: vi.fn(async (address: string) => (address === "GMALA" ? bad() : ("ok" as const))) });

    async function expectGoodPaidOnSecondRun(sender: PayoutSender) {
      const good = rows[rows.length - 1];
      await runCampaignPayoutJob(deps(sender));
      expect(good.status).toBe("pending");
      await runCampaignPayoutJob(deps(sender));
      expect(good.status).toBe("confirmed");
      expect(sender.submit).toHaveBeenCalledTimes(1);
    }

    it("sin línea de confianza: el pagable sale en la siguiente corrida", () =>
      expectGoodPaidOnSecondRun(checkIf(async () => "no_trustline")));

    it("destino que Horizon nunca resuelve: tampoco atora la fila", () =>
      expectGoodPaidOnSecondRun(checkIf(async () => "unavailable")));

    it("error inesperado: tampoco atora la fila", () =>
      expectGoodPaidOnSecondRun(checkIf(async () => Promise.reject(new Error("boom")))));

    it("campaign sin autorización: no frena a los demás campaigns", async () => {
      auth.assertDistributionAuthorized.mockImplementation(async (id: string) =>
        id === "cmp-malo" ? { ok: false, status: 409, error: "no autorizada" } : { ok: true, snapshotId: "s-1" }
      );
      await expectGoodPaidOnSecondRun(fakeSender());
    });
  });

  it("resuelve los sent, prepara y paga, contando cada cosa", async () => {
    prismaMock.campaignPayout.findMany.mockResolvedValueOnce([{ ...ROW, tx_hash: HASH }]).mockResolvedValueOnce([ROW]);
    prismaMock.campaign.findMany.mockResolvedValue([{ campaign_id: "cmp-2" }]);
    prismaMock.campaign.findUniqueOrThrow.mockResolvedValueOnce({ network: "testnet" }).mockResolvedValueOnce(approvedCampaign()).mockResolvedValue({ network: "testnet" });
    prismaMock.campaignPayout.findUnique.mockResolvedValue({
      recipient_type: "customer",
      wallet_address: "GCLIENTE",
      amount: D("12.5"),
      snapshot_entry: { wallet_address: "GCLIENTE", amount: D("12.5") },
      campaign: { merchant_wallet: "GCOMERCIO", snapshot: { merchant_amount: D("0") } },
    });
    const r = await runCampaignPayoutJob(deps());
    expect(r).toEqual({ prepared: 1, confirmed: 2, sent: 0, released: 0, waiting: 0, blocked: 0, errors: 0 });
  });
});

describe("listCampaignPayouts", () => {
  it("solo al dueño, con enlace al explorer en los confirmados", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue({
      admin_id: "adm",
      status: "paid",
      network: "testnet",
      payouts: [
        { ...ROW, status: "confirmed", tx_hash: HASH, attempts: 1, last_error: null },
        { ...ROW, payout_id: "p-2", status: "sent", tx_hash: "d".repeat(64), attempts: 1, last_error: null },
      ],
    });
    expect(await listCampaignPayouts("cmp-1", "otro")).toBeNull();
    const r = await listCampaignPayouts("cmp-1", "adm");
    expect(r?.payouts[0].explorer_url).toBe(`https://stellar.expert/explorer/testnet/tx/${HASH}`);
    expect(r?.payouts[1].explorer_url).toBeNull();
  });
});

describe("handleCampaignPayoutCron", () => {
  const SECRET = "secreto-de-prueba-largo";
  const previous = process.env.CRON_SECRET;
  const req = (token?: string) =>
    new Request("http://x/api/internal/campaigns/payouts", { headers: token ? { authorization: `Bearer ${token}` } : {} });
  afterEach(() => {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  });

  it("401 sin el secreto, 503 sin firma, 200 con todo", async () => {
    process.env.CRON_SECRET = SECRET;
    prismaMock.campaignPayout.findMany.mockResolvedValue([]);
    prismaMock.campaign.findMany.mockResolvedValue([]);
    expect((await handleCampaignPayoutCron(req("otro"), deps())).status).toBe(401);
    expect((await handleCampaignPayoutCron(req(SECRET), null)).status).toBe(503);
    expect((await handleCampaignPayoutCron(req(SECRET), deps())).status).toBe(200);
  });
});
