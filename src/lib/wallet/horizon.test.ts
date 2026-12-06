import { describe, expect, it, vi } from "vitest";

import {
  WalletUnavailableError,
  fetchAccountMovements,
  fetchAccountSnapshot,
  parseAccountBalances,
  parsePaymentRecord,
} from "src/lib/wallet/horizon";

const ME = "GAD5O3J4EIAFVWVUJ6RSTFO2SOHUKCBIUPGJAZR6MMGHX53QXNZKFWH5";
const OTHER = "GCCTOPQUNKXWVNXAD6XXUP5GAEPQGQSFSIJI4IZ5JQNJKSEPU7ISNMAI";
const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe("parseAccountBalances", () => {
  it("pone XLM primero y omite pools de liquidez", () => {
    const balances = parseAccountBalances({
      balances: [
        { balance: "5.0000000", asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER },
        { balance: "1.0000000", asset_type: "liquidity_pool_shares" },
        { balance: "54.4059002", asset_type: "native" },
      ],
    });
    expect(balances).toEqual([
      { asset_code: "XLM", asset_issuer: null, amount: "54.4059002" },
      { asset_code: "USDC", asset_issuer: ISSUER, amount: "5.0000000" },
    ]);
  });

  it("devuelve vacío si la respuesta no trae saldos", () => {
    expect(parseAccountBalances(null)).toEqual([]);
  });
});

describe("parsePaymentRecord", () => {
  const base = {
    paging_token: "123",
    created_at: "2026-11-28T03:19:49Z",
    transaction_hash: "a".repeat(64),
    transaction_successful: true,
  };

  it("marca como entrada un pago recibido y detecta el memo de Tonki", () => {
    const m = parsePaymentRecord(
      {
        ...base,
        type: "payment",
        from: OTHER,
        to: ME,
        amount: "12.5000000",
        asset_type: "native",
        transaction: { memo_type: "text", memo: "tonki-0123456789abcdef" },
      },
      ME
    );
    expect(m).toMatchObject({
      direction: "in",
      amount: "12.5000000",
      asset_code: "XLM",
      counterparty: OTHER,
      tonki_charge: true,
    });
  });

  it("en un path payment enviado cuenta el activo de origen", () => {
    const m = parsePaymentRecord(
      {
        ...base,
        type: "path_payment_strict_send",
        from: ME,
        to: OTHER,
        amount: "3.0000000",
        asset_type: "credit_alphanum4",
        asset_code: "USDC",
        source_amount: "20.0000000",
        source_asset_type: "native",
      },
      ME
    );
    expect(m).toMatchObject({
      type: "path_payment",
      direction: "out",
      amount: "20.0000000",
      asset_code: "XLM",
      counterparty: OTHER,
    });
  });

  it("una conversión dentro de la misma wallet no tiene contraparte", () => {
    const m = parsePaymentRecord(
      {
        ...base,
        type: "path_payment_strict_receive",
        from: ME,
        to: ME,
        amount: "3.0000000",
        asset_type: "credit_alphanum4",
        asset_code: "USDC",
      },
      ME
    );
    expect(m).toMatchObject({ direction: "in", asset_code: "USDC", counterparty: null });
  });

  it("lee la creación de la cuenta como el primer depósito", () => {
    const m = parsePaymentRecord(
      { ...base, type: "create_account", funder: OTHER, account: ME, starting_balance: "2.0000000" },
      ME
    );
    expect(m).toMatchObject({
      type: "create_account",
      direction: "in",
      amount: "2.0000000",
      counterparty: OTHER,
    });
  });

  it("ignora operaciones fallidas, ajenas o sin datos", () => {
    expect(
      parsePaymentRecord(
        { ...base, transaction_successful: false, type: "payment", from: OTHER, to: ME, amount: "1", asset_type: "native" },
        ME
      )
    ).toBeNull();
    expect(
      parsePaymentRecord(
        { ...base, type: "payment", from: OTHER, to: ISSUER, amount: "1", asset_type: "native" },
        ME
      )
    ).toBeNull();
    expect(parsePaymentRecord({ ...base, type: "account_merge" }, ME)).toBeNull();
  });
});

describe("fetchAccountSnapshot", () => {
  it("una cuenta que no existe en Horizon está sin activar", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("", { status: 404 }));
    await expect(fetchAccountSnapshot("https://h", ME, fetchImpl)).resolves.toEqual({
      funded: false,
    });
  });

  it("un error de Horizon o de red no se confunde con saldo cero", async () => {
    const down = vi.fn().mockResolvedValue(new Response("", { status: 503 }));
    await expect(fetchAccountSnapshot("https://h", ME, down)).rejects.toBeInstanceOf(
      WalletUnavailableError
    );
    const offline = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await expect(fetchAccountSnapshot("https://h", ME, offline)).rejects.toBeInstanceOf(
      WalletUnavailableError
    );
  });
});

describe("fetchAccountMovements", () => {
  it("da cursor solo cuando la página viene llena, desde el último registro crudo", async () => {
    const records = [
      { paging_token: "9", type: "payment", from: OTHER, to: ME, amount: "1", asset_type: "native", created_at: "2026-11-28T00:00:00Z", transaction_hash: "b".repeat(64) },
      { paging_token: "8", type: "account_merge" },
    ];
    const fetchImpl = vi.fn().mockResolvedValue(json({ _embedded: { records } }));
    const page = await fetchAccountMovements("https://h", ME, "10", fetchImpl, 2);

    expect(page.movements).toHaveLength(1);
    expect(page.next_cursor).toBe("8");
    const url = String(fetchImpl.mock.calls[0][0]);
    expect(url).toContain("cursor=10");
    expect(url).toContain("join=transactions");
    expect(url).toContain("order=desc");
  });

  it("sin página llena no hay más", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ _embedded: { records: [] } }));
    const page = await fetchAccountMovements("https://h", ME, null, fetchImpl);
    expect(page).toEqual({ movements: [], next_cursor: null });
  });
});
