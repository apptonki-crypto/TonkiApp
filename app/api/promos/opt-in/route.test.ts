import { beforeEach, describe, expect, it, vi } from "vitest";

const gate = vi.hoisted(() => ({ requireActiveClientSession: vi.fn() }));
vi.mock("src/lib/api/requireActiveClient", () => gate);
const optin = vi.hoisted(() => ({ setPromoOptIn: vi.fn() }));
vi.mock("src/lib/coupons/optin", () => optin);

import { POST } from "./route";

const EST = "11111111-1111-4111-8111-111111111111";
const call = (body: unknown) =>
  POST(new Request("http://x/api/promos/opt-in", { method: "POST", body: JSON.stringify(body) }));

describe("POST /api/promos/opt-in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gate.requireActiveClientSession.mockResolvedValue({ ok: true, userId: "u1" });
    optin.setPromoOptIn.mockResolvedValue({ ok: true, opt_in: { establishment_id: EST, opted_in: true } });
  });

  it("200 y llama con el usuario de la sesión", async () => {
    const res = await call({ establishment_id: EST, opted_in: true });
    expect(res.status).toBe(200);
    expect((await res.json()).opt_in.opted_in).toBe(true);
    expect(optin.setPromoOptIn).toHaveBeenCalledWith("u1", EST, true);
  });

  it("400 con datos inválidos", async () => {
    expect((await call({ establishment_id: "x", opted_in: true })).status).toBe(400);
    expect((await call({ establishment_id: EST })).status).toBe(400);
    expect(optin.setPromoOptIn).not.toHaveBeenCalled();
  });

  it("404 si el local no existe", async () => {
    optin.setPromoOptIn.mockResolvedValue({ ok: false, status: 404, error: "Ese local no existe." });
    const res = await call({ establishment_id: EST, opted_in: false });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Ese local no existe.");
  });

  it("respeta el gate", async () => {
    gate.requireActiveClientSession.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await call({ establishment_id: EST, opted_in: true })).status).toBe(401);
  });

  it("500 si falla", async () => {
    optin.setPromoOptIn.mockRejectedValue(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call({ establishment_id: EST, opted_in: true });
    spy.mockRestore();
    expect(res.status).toBe(500);
  });
});
