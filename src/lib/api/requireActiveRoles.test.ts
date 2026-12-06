import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
const sessionMock = vi.hoisted(() => ({
  getSessionUserId: vi.fn(),
  getSessionFromCookies: vi.fn(),
}));

vi.mock("src/lib/db", () => ({ default: prismaMock }));
vi.mock("src/lib/auth/session", () => sessionMock);

import { requireActiveAdminSession } from "./requireActiveAdmin";
import { requireActiveClientSession } from "./requireActiveClient";

async function statusOf(gate: { ok: boolean; response?: Response }) {
  return gate.ok ? 200 : gate.response!.status;
}

describe("requireActiveAdminSession (quién puede aprobar operaciones del negocio)", () => {
  beforeEach(() => {
    sessionMock.getSessionUserId.mockResolvedValue("u-1");
  });

  it("deja pasar a un negocio activo", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ status: "active", type: "admin" });
    expect(await statusOf(await requireActiveAdminSession())).toBe(200);
  });

  it("sin sesión: 401", async () => {
    sessionMock.getSessionUserId.mockResolvedValue(null);
    expect(await statusOf(await requireActiveAdminSession())).toBe(401);
  });

  it("un cliente o un mesero no pueden actuar como negocio: 403", async () => {
    for (const type of ["user", "staff"]) {
      prismaMock.user.findUnique.mockResolvedValue({ status: "active", type });
      expect(await statusOf(await requireActiveAdminSession())).toBe(403);
    }
  });

  it("un negocio suspendido pierde el acceso aunque su JWT diga admin: 403", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ status: "suspended", type: "admin" });
    expect(await statusOf(await requireActiveAdminSession())).toBe(403);
  });

  it("un usuario borrado de la base: 403", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    expect(await statusOf(await requireActiveAdminSession())).toBe(403);
  });
});

describe("requireActiveClientSession (quién puede pagar y participar)", () => {
  beforeEach(() => {
    sessionMock.getSessionFromCookies.mockResolvedValue({ userId: "u-1", role: "user" });
  });

  it("deja pasar a un cliente activo", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ status: "active", type: "user" });
    const gate = await requireActiveClientSession();
    expect(gate).toMatchObject({ ok: true, userId: "u-1" });
  });

  it("sin sesión: 401", async () => {
    sessionMock.getSessionFromCookies.mockResolvedValue(null);
    expect(await statusOf(await requireActiveClientSession())).toBe(401);
  });

  it("un negocio o un mesero no pueden actuar como cliente: 403", async () => {
    for (const type of ["admin", "staff"]) {
      prismaMock.user.findUnique.mockResolvedValue({ status: "active", type });
      expect(await statusOf(await requireActiveClientSession())).toBe(403);
    }
  });

  it("un cliente suspendido: 403", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ status: "suspended", type: "user" });
    expect(await statusOf(await requireActiveClientSession())).toBe(403);
  });
});
