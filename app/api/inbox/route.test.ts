import { beforeEach, describe, expect, it, vi } from "vitest";

const gate = vi.hoisted(() => ({ requireActiveClientSession: vi.fn() }));
vi.mock("src/lib/api/requireActiveClient", () => gate);
const inbox = vi.hoisted(() => ({ listInbox: vi.fn() }));
vi.mock("src/lib/coupons/inbox", () => inbox);

import { GET } from "./route";

describe("GET /api/inbox", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gate.requireActiveClientSession.mockResolvedValue({ ok: true, userId: "u1" });
    inbox.listInbox.mockResolvedValue([{ message_id: "m1" }]);
  });

  it("200 con mensajes y Cache-Control privado", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await res.json()).messages).toEqual([{ message_id: "m1" }]);
    expect(inbox.listInbox).toHaveBeenCalledWith("u1");
  });

  it("respeta el gate", async () => {
    gate.requireActiveClientSession.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await GET()).status).toBe(401);
    expect(inbox.listInbox).not.toHaveBeenCalled();
  });

  it("500 si falla", async () => {
    inbox.listInbox.mockRejectedValue(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await GET();
    spy.mockRestore();
    expect(res.status).toBe(500);
  });
});
