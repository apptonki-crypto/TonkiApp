import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const prismaMock = vi.hoisted(() => ({
  charge: { findUnique: vi.fn(), updateMany: vi.fn() },
  user: { findUnique: vi.fn() },
}));
const creditChargeForUser = vi.hoisted(() => vi.fn());
const verifyPaymentOnChain = vi.hoisted(() => vi.fn());

vi.mock("src/lib/db", () => ({ default: prismaMock }));
vi.mock("src/lib/charges/creditCharge", () => ({ creditChargeForUser }));
vi.mock("src/lib/charges/settlement/horizon", () => ({ verifyPaymentOnChain }));

import { settleChargePayment } from "./settle";

const token = "abcdefghijklmnopqrstuv";
const hash = "b".repeat(64);

const awaiting = {
  charge_id: "charge-1",
  status: "pending",
  pay_asset_code: "XLM",
  pay_asset_issuer: null,
  pay_amount: new Prisma.Decimal("10.0000000"),
  pay_destination: `G${"B".repeat(55)}`,
  pay_memo: "tonki-0123456789abcdef",
  pay_network: "testnet",
  pay_payer_user_id: "user-1",
  pay_status: "awaiting",
};

describe("settleChargePayment: rutas fallidas", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.charge.findUnique.mockResolvedValue(awaiting);
    prismaMock.user.findUnique.mockResolvedValue({ wallet_address: `G${"C".repeat(55)}` });
  });

  it.each([
    ["failed", "falló en la red"],
    ["memo_mismatch", "no corresponde a este cobro"],
    ["no_matching_payment", "no llegó a la wallet del negocio"],
    ["underpaid", "menor al monto"],
  ])("%s: 402, sin marcar pagado ni acreditar", async (reason, text) => {
    verifyPaymentOnChain.mockResolvedValue({ ok: false, reason });
    const r = await settleChargePayment(token, "user-1", hash);
    expect(r).toMatchObject({ ok: false, status: 402 });
    if (!r.ok) expect(r.error).toContain(text);
    expect(prismaMock.charge.updateMany).not.toHaveBeenCalled();
    expect(creditChargeForUser).not.toHaveBeenCalled();
  });

  it("Horizon caído: 202 para reintentar, sin acreditar", async () => {
    verifyPaymentOnChain.mockResolvedValue({ ok: false, reason: "unavailable" });
    const r = await settleChargePayment(token, "user-1", hash);
    expect(r).toMatchObject({ ok: false, status: 202, retry: true });
    expect(creditChargeForUser).not.toHaveBeenCalled();
  });

  it("el hash se pasa a minúsculas y con el remitente de la wallet del cliente", async () => {
    verifyPaymentOnChain.mockResolvedValue({ ok: false, reason: "failed" });
    await settleChargePayment(token, "user-1", "B".repeat(64));
    expect(verifyPaymentOnChain).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ hash, payerAddress: `G${"C".repeat(55)}` }),
      undefined
    );
  });

  it("un cobro ya acreditado no se vuelve a verificar ni a acreditar: 409", async () => {
    prismaMock.charge.findUnique.mockResolvedValue({ ...awaiting, status: "credited" });
    const r = await settleChargePayment(token, "user-1", hash);
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(verifyPaymentOnChain).not.toHaveBeenCalled();
    expect(creditChargeForUser).not.toHaveBeenCalled();
  });
});
