import { SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

import {
  CUSTOMER_SESSION_VALID_FROM_SEC,
  SESSION_JWT_AUD,
  SESSION_JWT_ISS,
  createSessionToken,
  verifySessionToken,
} from "src/lib/auth/session";

const SECRET = "x".repeat(40);

async function tokenIssuedAt(role: string, iat: number) {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(SESSION_JWT_ISS)
    .setAudience(SESSION_JWT_AUD)
    .setSubject("u1")
    .setIssuedAt(iat)
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(SECRET));
}

describe("sesiones de clientes anteriores al corte", () => {
  beforeAll(() => {
    process.env.AUTH_SECRET = SECRET;
  });

  it("rechaza un cliente con sesión previa al corte", async () => {
    const old = await tokenIssuedAt("user", CUSTOMER_SESSION_VALID_FROM_SEC - 60);
    expect(await verifySessionToken(old)).toBeNull();
  });

  it("acepta una sesión nueva de cliente", async () => {
    const fresh = await createSessionToken({ userId: "u1", role: "user" });
    expect(await verifySessionToken(fresh)).toEqual({ userId: "u1", role: "user" });
  });

  it("no afecta a negocios", async () => {
    const old = await tokenIssuedAt("admin", CUSTOMER_SESSION_VALID_FROM_SEC - 60);
    expect(await verifySessionToken(old)).toEqual({ userId: "u1", role: "admin" });
  });
});
