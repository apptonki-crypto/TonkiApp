import { describe, expect, it } from "vitest";

import { readAdsWallet } from "./config";

const A = `G${"A".repeat(55)}`;
const M = `G${"M".repeat(55)}`;

describe("wallet que cobra los anuncios", () => {
  it("usa ADS_WALLET_ADDRESS si existe", () => {
    expect(readAdsWallet({ ADS_WALLET_ADDRESS: A, MEMBERSHIP_WALLET_ADDRESS: M } as never)).toBe(A);
  });
  it("si no, la de la membresía", () => {
    expect(readAdsWallet({ MEMBERSHIP_WALLET_ADDRESS: M } as never)).toBe(M);
  });
  it("una dirección inválida no cuenta", () => {
    expect(readAdsWallet({ ADS_WALLET_ADDRESS: "nope" } as never)).toBeNull();
  });
});
