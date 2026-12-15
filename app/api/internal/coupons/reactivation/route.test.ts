import { beforeEach, describe, expect, it, vi } from "vitest";

const cron = vi.hoisted(() => ({ handleReactivationCron: vi.fn() }));
vi.mock("src/lib/coupons/reactivation-cron", () => cron);

import { GET, POST, dynamic } from "./route";

describe("/api/internal/coupons/reactivation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cron.handleReactivationCron.mockResolvedValue(new Response("ok", { status: 200 }));
  });

  it("es dinámica", () => expect(dynamic).toBe("force-dynamic"));

  it("GET y POST delegan en el cron", async () => {
    const req = new Request("http://x/api/internal/coupons/reactivation");
    expect((await GET(req)).status).toBe(200);
    expect((await POST(req)).status).toBe(200);
    expect(cron.handleReactivationCron).toHaveBeenCalledTimes(2);
  });
});
