import { beforeEach, describe, expect, it, vi } from "vitest";

const gate = vi.hoisted(() => ({ requireActiveClientSession: vi.fn() }));
vi.mock("src/lib/api/requireActiveClient", () => gate);
const inbox = vi.hoisted(() => ({ markInboxRead: vi.fn() }));
vi.mock("src/lib/coupons/inbox", () => inbox);

import { POST } from "./route";

const call = (id = "m1") =>
  POST(new Request("http://x/api/inbox/m1/read", { method: "POST" }), { params: Promise.resolve({ messageId: id }) });

describe("POST /api/inbox/[messageId]/read", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gate.requireActiveClientSession.mockResolvedValue({ ok: true, userId: "u1" });
    inbox.markInboxRead.mockResolvedValue(true);
  });

  it("200 y usa el usuario de la sesión", async () => {
    const res = await call("m9");
    expect(res.status).toBe(200);
    expect(inbox.markInboxRead).toHaveBeenCalledWith("u1", "m9");
  });

  it("404 si no es del usuario", async () => {
    inbox.markInboxRead.mockResolvedValue(false);
    expect((await call()).status).toBe(404);
  });

  it("respeta el gate", async () => {
    gate.requireActiveClientSession.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await call()).status).toBe(403);
  });
});
