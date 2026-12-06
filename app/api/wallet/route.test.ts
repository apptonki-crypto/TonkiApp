import { beforeEach, describe, expect, it, vi } from "vitest";

const ADDRESS = "GAD5O3J4EIAFVWVUJ6RSTFO2SOHUKCBIUPGJAZR6MMGHX53QXNZKFWH5";

const sessionMock = vi.hoisted(() => ({ readSessionWallet: vi.fn() }));
const summaryMock = vi.hoisted(() => ({
  readWalletSummary: vi.fn(),
  readWalletMovements: vi.fn(),
  explorerUrlFor: vi.fn(() => "https://stellar.expert/explorer/testnet"),
}));

vi.mock("src/lib/wallet/session", () => sessionMock);
vi.mock("src/lib/wallet/summary", () => summaryMock);

import { GET as getSummary } from "./route";
import { GET as getMovements } from "./movements/route";

const unauthorized = () => ({
  ok: false as const,
  response: Response.json({ success: false, error: "No autenticado" }, { status: 401 }),
});

describe("GET /api/wallet", () => {
  beforeEach(() => {
    sessionMock.readSessionWallet.mockResolvedValue({ ok: true, address: ADDRESS });
    summaryMock.readWalletSummary.mockResolvedValue({
      address: ADDRESS,
      network: "testnet",
      funded: true,
      balances: [
        { asset_code: "XLM", asset_issuer: null, amount: "100.0000000" },
        { asset_code: "USDC", asset_issuer: "GBBD…", amount: "25.5000000" },
      ],
      total_mxn: 1200,
      explorer_url: "x",
    });
  });

  it("sin sesión: 401 y no consulta Stellar", async () => {
    sessionMock.readSessionWallet.mockResolvedValue(unauthorized());
    const res = await getSummary();
    expect(res.status).toBe(401);
    expect(summaryMock.readWalletSummary).not.toHaveBeenCalled();
  });

  it("devuelve los saldos de la wallet de la sesión, XLM y USDC", async () => {
    const res = await getSummary();
    const body = await res.json();
    expect(summaryMock.readWalletSummary).toHaveBeenCalledWith(ADDRESS);
    expect(body.wallet.balances.map((b: { asset_code: string }) => b.asset_code)).toEqual([
      "XLM",
      "USDC",
    ]);
  });

  it("la respuesta no expone llaves ni secretos", async () => {
    const text = JSON.stringify(await (await getSummary()).json());
    expect(text).not.toMatch(/secret|private|seed|mnemonic/i);
    expect(text).not.toMatch(/\bS[A-Z2-7]{55}\b/); // formato de llave secreta Stellar
  });
});

describe("GET /api/wallet/movements", () => {
  beforeEach(() => {
    sessionMock.readSessionWallet.mockResolvedValue({ ok: true, address: ADDRESS });
    summaryMock.readWalletMovements.mockResolvedValue({
      movements: [],
      next_cursor: null,
      explorer_url: "x",
    });
  });

  it("sin sesión: 401", async () => {
    sessionMock.readSessionWallet.mockResolvedValue(unauthorized());
    const res = await getMovements(new Request("http://x/api/wallet/movements"));
    expect(res.status).toBe(401);
    expect(summaryMock.readWalletMovements).not.toHaveBeenCalled();
  });

  it("ignora un parámetro `address`: solo lee la wallet de la sesión", async () => {
    const otra = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
    await getMovements(new Request(`http://x/api/wallet/movements?address=${otra}`));
    expect(summaryMock.readWalletMovements).toHaveBeenCalledWith(ADDRESS, null);
  });

  it("rechaza un cursor inválido", async () => {
    const res = await getMovements(new Request("http://x/api/wallet/movements?cursor=abc"));
    expect(res.status).toBe(400);
  });

  it("sin wallet válida devuelve historial vacío", async () => {
    sessionMock.readSessionWallet.mockResolvedValue({ ok: true, address: null });
    const res = await getMovements(new Request("http://x/api/wallet/movements"));
    expect((await res.json()).movements).toEqual([]);
    expect(summaryMock.readWalletMovements).not.toHaveBeenCalled();
  });
});
