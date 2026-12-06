import { describe, expect, it, vi } from "vitest";

vi.mock("src/lib/db", () => ({ default: {} }));

import { needsRenewalFundsAlert } from "./funds";

const NOW = new Date("2026-12-06T12:00:00Z");
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();
const short = { asset_code: "XLM", amount: "100", available: "1", enough: false };
const plenty = { asset_code: "USDC", amount: "20", available: "50", enough: true };
const unknown = { asset_code: "USDC", amount: "20", available: null, enough: null };

describe("needsRenewalFundsAlert", () => {
  it("vigente, vence en 3 días y no alcanza en ningún activo: avisa", () => {
    expect(needsRenewalFundsAlert({ active: true, expires_at: inDays(3) }, [short], NOW)).toBe(true);
  });

  it("si alcanza en algún activo no avisa", () => {
    expect(needsRenewalFundsAlert({ active: true, expires_at: inDays(3) }, [short, plenty], NOW)).toBe(false);
  });

  it("si un saldo no se pudo leer no avisa", () => {
    expect(needsRenewalFundsAlert({ active: true, expires_at: inDays(3) }, [short, unknown], NOW)).toBe(false);
  });

  it("falta más de 5 días, o no está vigente: no avisa", () => {
    expect(needsRenewalFundsAlert({ active: true, expires_at: inDays(6) }, [short], NOW)).toBe(false);
    expect(needsRenewalFundsAlert({ active: false, expires_at: inDays(-1) }, [short], NOW)).toBe(false);
  });
});
