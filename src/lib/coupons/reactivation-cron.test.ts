import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const job = vi.hoisted(() => ({ runReactivationJob: vi.fn() }));
vi.mock("./reactivation-job", () => job);

import { handleReactivationCron } from "./reactivation-cron";

const SECRET = "secreto-de-prueba-largo";
const req = (token?: string) =>
  new Request("http://x/api/internal/coupons/reactivation", {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

describe("handleReactivationCron", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = SECRET;
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it("503 sin CRON_SECRET", async () => {
    delete process.env.CRON_SECRET;
    expect((await handleReactivationCron(req(SECRET))).status).toBe(503);
    expect(job.runReactivationJob).not.toHaveBeenCalled();
  });

  it("401 con secreto malo, de otra longitud o ausente", async () => {
    expect((await handleReactivationCron(req("otro-secreto"))).status).toBe(401);
    expect((await handleReactivationCron(req(`${SECRET}x`))).status).toBe(401);
    expect((await handleReactivationCron(req())).status).toBe(401);
    expect(job.runReactivationJob).not.toHaveBeenCalled();
  });

  it("200 con run_day, already_done y stats", async () => {
    job.runReactivationJob.mockResolvedValue({
      run_day: "2026-12-17",
      already_done: false,
      stats: { checked: 5, issued: 2, skipped: 1, expired: 3, failed: 0 },
    });
    const res = await handleReactivationCron(req(SECRET));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      run_day: "2026-12-17",
      already_done: false,
      checked: 5,
      issued: 2,
      skipped: 1,
      expired: 3,
      failed: 0,
    });
  });

  it("500 si el job truena", async () => {
    job.runReactivationJob.mockRejectedValue(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handleReactivationCron(req(SECRET));
    spy.mockRestore();
    expect(res.status).toBe(500);
  });
});
