import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
const sessionMock = vi.hoisted(() => ({ getSessionUserId: vi.fn() }));

vi.mock("src/lib/db", () => ({ default: prismaMock }));
vi.mock("src/lib/auth/session", () => sessionMock);

import { readSessionWallet } from "./session";

const ADDRESS = "GAD5O3J4EIAFVWVUJ6RSTFO2SOHUKCBIUPGJAZR6MMGHX53QXNZKFWH5";

describe("readSessionWallet", () => {
  beforeEach(() => {
    sessionMock.getSessionUserId.mockResolvedValue("u-1");
  });

  it("negocio, cliente y mesero ven su propia wallet", async () => {
    for (const type of ["admin", "user", "staff"]) {
      prismaMock.user.findUnique.mockResolvedValue({
        status: "active",
        wallet_address: ADDRESS,
        type,
      });
      expect(await readSessionWallet()).toEqual({ ok: true, address: ADDRESS });
    }
  });

  it("consulta solo al usuario de la sesión", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ status: "active", wallet_address: ADDRESS });
    await readSessionWallet();
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { user_id: "u-1" } })
    );
  });

  it("sin sesión: 401", async () => {
    sessionMock.getSessionUserId.mockResolvedValue(null);
    const r = await readSessionWallet();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(401);
  });

  it("cuenta suspendida: 403", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ status: "suspended", wallet_address: ADDRESS });
    const r = await readSessionWallet();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(403);
  });

  it("una dirección que no es Stellar se trata como sin wallet", async () => {
    for (const bad of [null, "", "no-es-una-wallet", ADDRESS.toLowerCase()]) {
      prismaMock.user.findUnique.mockResolvedValue({ status: "active", wallet_address: bad });
      expect(await readSessionWallet()).toEqual({ ok: true, address: null });
    }
  });
});
