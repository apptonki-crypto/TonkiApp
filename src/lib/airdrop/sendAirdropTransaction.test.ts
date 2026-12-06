import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("src/lib/db", () => ({ default: {} }));

import {
  formatHorizonError,
  getAirdropHorizonConfig,
} from "src/lib/airdrop/sendAirdropTransaction";

afterEach(() => vi.unstubAllEnvs());

describe("getAirdropHorizonConfig", () => {
  it("sigue la red de Pollar si no hay variable propia", () => {
    vi.stubEnv("STELLAR_AIRDROP_NETWORK", "");
    vi.stubEnv("NEXT_PUBLIC_POLLAR_NETWORK", "testnet");
    delete process.env.STELLAR_AIRDROP_NETWORK;
    expect(getAirdropHorizonConfig().url).toContain("testnet");
  });

  it("la variable propia manda sobre la de Pollar", () => {
    vi.stubEnv("STELLAR_AIRDROP_NETWORK", "public");
    vi.stubEnv("NEXT_PUBLIC_POLLAR_NETWORK", "testnet");
    expect(getAirdropHorizonConfig().url).not.toContain("testnet");
  });
});

describe("formatHorizonError", () => {
  it("explica un 404 del SDK en vez de mostrar 'Not Found'", () => {
    const err = Object.assign(new Error("Not Found"), {
      response: { status: 404, title: "Resource Missing" },
    });
    expect(formatHorizonError(err).message).toMatch(/no existe en la red/);
  });

  it("conserva los result codes de Horizon", () => {
    const err = {
      response: {
        data: { title: "Transaction Failed", extras: { result_codes: { operations: ["op_no_trust"] } } },
      },
    };
    expect(formatHorizonError(err).message).toMatch(/trustline/);
  });
});
