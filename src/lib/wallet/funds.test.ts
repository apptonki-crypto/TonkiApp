import { afterEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

import {
  fundsFor,
  payerFundsForIntent,
  quotePayerFunds,
  readPayerAccount,
  spendableBalance,
} from "./funds";

const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const USDC = { type: "credit_alphanum4" as const, code: "USDC", issuer: ISSUER };
const XLM = { type: "native" as const };
const PAYER = `G${"C".repeat(55)}`;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("spendableBalance", () => {
  it("XLM: descuenta la reserva mínima y lo comprometido en ofertas", () => {
    // 2 base + 1 trustline = 3 entradas × 0.5 = 1.5 XLM de reserva.
    const account = {
      subentry_count: 1,
      balances: [{ asset_type: "native", balance: "10.0000000", selling_liabilities: "1.0000000" }],
    };
    expect(spendableBalance(account, XLM).toString()).toBe("7.5");
  });

  it("XLM: las entradas patrocinadas por Pollar no cuentan como reserva propia", () => {
    // Cuenta real de Pollar: 1 trustline, 3 entradas patrocinadas, 0 XLM.
    const account = {
      subentry_count: 1,
      num_sponsored: 3,
      balances: [{ asset_type: "native", balance: "0.0000000" }],
    };
    expect(spendableBalance(account, XLM).toString()).toBe("0");
    const funded = { ...account, balances: [{ asset_type: "native", balance: "3.0000000" }] };
    expect(spendableBalance(funded, XLM).toString()).toBe("3");
  });

  it("USDC: saldo menos ofertas, sin reserva; sin línea de confianza es 0", () => {
    const account = {
      balances: [
        { asset_type: "native", balance: "5" },
        {
          asset_type: "credit_alphanum4",
          asset_code: "USDC",
          asset_issuer: ISSUER,
          balance: "10.0000000",
          selling_liabilities: "2.5000000",
        },
      ],
    };
    expect(spendableBalance(account, USDC).toString()).toBe("7.5");
    expect(spendableBalance({ balances: [{ asset_type: "native", balance: "5" }] }, USDC).toString()).toBe("0");
  });

  it("nunca es negativo", () => {
    const account = { balances: [{ asset_type: "native", balance: "0.2" }] };
    expect(spendableBalance(account, XLM).toString()).toBe("0");
  });
});

describe("fundsFor", () => {
  const account = { balances: [{ asset_type: "native", balance: "3" }] };

  it("compara el monto contra el saldo gastable", () => {
    expect(fundsFor({ status: "ok", account }, XLM, new Prisma.Decimal("2.1276596"))).toEqual({
      asset_code: "XLM",
      amount: "2.1276596",
      available: "2.0000000",
      enough: false,
    });
  });

  it("cuenta inexistente: saldo 0, no alcanza", () => {
    expect(fundsFor({ status: "missing" }, XLM, new Prisma.Decimal("1")).enough).toBe(false);
  });

  it("Horizon caído o sin tipo de cambio: no se sabe (enough null), no se bloquea", () => {
    expect(fundsFor({ status: "unavailable" }, XLM, new Prisma.Decimal("1"))).toMatchObject({
      available: null,
      enough: null,
    });
    expect(fundsFor({ status: "ok", account }, XLM, null)).toMatchObject({ amount: null, enough: null });
  });
});

describe("readPayerAccount", () => {
  it("404 es una cuenta que no existe; 5xx o error de red es unavailable", async () => {
    const notFound = vi.fn(async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
    expect(await readPayerAccount(PAYER, notFound, "https://h")).toEqual({ status: "missing" });
    const down = vi.fn(async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    expect(await readPayerAccount(PAYER, down, "https://h")).toEqual({ status: "unavailable" });
    const offline = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await readPayerAccount(PAYER, offline, "https://h")).toEqual({ status: "unavailable" });
  });
});

describe("quotePayerFunds", () => {
  it("cotiza cada activo habilitado contra una sola lectura del saldo", async () => {
    vi.stubEnv("PAYMENT_ASSETS", `native,USDC:${ISSUER}`);
    const fetchImpl = vi.fn(async () =>
      Response.json({
        subentry_count: 1,
        num_sponsored: 3,
        balances: [
          { asset_type: "native", balance: "0" },
          { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "10" },
        ],
      })
    ) as unknown as typeof fetch;
    const rates: Record<string, string> = { native: "4", credit_alphanum4: "20" };
    const funds = await quotePayerFunds(5, PAYER, {
      fetchImpl,
      readRate: async (asset) => new Prisma.Decimal(rates[asset.type]),
    });
    expect(funds).toEqual([
      { asset_code: "XLM", amount: "1.2500000", available: "0.0000000", enough: false },
      { asset_code: "USDC", amount: "0.2500000", available: "10.0000000", enough: true },
    ]);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("sin wallet del pagador no consulta Horizon", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const funds = await quotePayerFunds(5, null, {
      fetchImpl,
      readRate: async () => new Prisma.Decimal("4"),
    });
    expect(funds[0]).toMatchObject({ available: null, enough: null });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("payerFundsForIntent", () => {
  it("sin dirección devuelve null; con dirección compara contra el monto del intent", async () => {
    const readPayer = vi.fn(async () => ({
      status: "ok" as const,
      account: { balances: [{ asset_type: "native", balance: "10" }] },
    }));
    expect(await payerFundsForIntent({ asset: XLM, amount: "2" }, null, readPayer)).toBeNull();
    expect(readPayer).not.toHaveBeenCalled();
    const funds = await payerFundsForIntent({ asset: XLM, amount: "2" }, PAYER, readPayer);
    expect(funds).toMatchObject({ enough: true, available: "9.0000000" });
  });
});
