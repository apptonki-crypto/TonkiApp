import { describe, expect, it } from "vitest";

import { computeMembershipWindow, readMembershipWallet } from "src/lib/membership/config";

const DAY = 86_400_000;

describe("computeMembershipWindow", () => {
  const now = new Date("2026-12-06T00:00:00Z");
  it("empieza ahora si no hay membresía", () => {
    const w = computeMembershipWindow(null, now);
    expect(w.starts_at).toEqual(now);
    expect(w.expires_at.getTime() - now.getTime()).toBe(30 * DAY);
  });
  it("suma a la vigencia actual al renovar", () => {
    const current = new Date(now.getTime() + 10 * DAY);
    expect(computeMembershipWindow(current, now).expires_at.getTime()).toBe(current.getTime() + 30 * DAY);
  });
  it("ignora una vigencia vencida", () => {
    const w = computeMembershipWindow(new Date(now.getTime() - DAY), now);
    expect(w.starts_at).toEqual(now);
  });
});

describe("readMembershipWallet", () => {
  it("valida la dirección", () => {
    expect(readMembershipWallet({ MEMBERSHIP_WALLET_ADDRESS: "nope" } as never)).toBeNull();
    const ok = "G" + "A".repeat(55);
    expect(readMembershipWallet({ MEMBERSHIP_WALLET_ADDRESS: ok } as never)).toBe(ok);
  });
});
