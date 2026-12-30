import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "src/generated/prisma/client";

const prismaMock = vi.hoisted(() => ({ campaign: { findUnique: vi.fn() } }));
const math = vi.hoisted(() => ({ snapshotEntriesHash: vi.fn() }));
const payable = vi.hoisted(() => ({ assertCampaignPayable: vi.fn() }));
vi.mock("src/lib/db", () => ({ default: prismaMock }));
vi.mock("./snapshot-math", () => math);
vi.mock("./payable", () => payable);

import { assertDistributionAuthorized } from "./distribution";

const D = (v: string) => new Prisma.Decimal(v);

function row(over: Record<string, unknown> = {}, snapOver: Record<string, unknown> | null = {}) {
  return {
    status: "approved",
    admin_id: "negocio-1",
    snapshot:
      snapOver === null
        ? null
        : {
            snapshot_id: "s-1",
            status: "approved",
            approved_by_user_id: "negocio-1",
            entries_hash: "h1",
            total_customers_amount: D("100"),
            entries: [{ amount: D("60") }, { amount: D("40") }],
            ...snapOver,
          },
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  prismaMock.campaign.findUnique.mockResolvedValue(row());
  math.snapshotEntriesHash.mockReturnValue("h1");
  payable.assertCampaignPayable.mockResolvedValue({ ok: true });
});

describe("assertDistributionAuthorized", () => {
  it("ok con todo en regla", async () => {
    expect(await assertDistributionAuthorized("c-1")).toEqual({ ok: true, snapshotId: "s-1" });
  });

  it("404 si no existe", async () => {
    prismaMock.campaign.findUnique.mockResolvedValue(null);
    expect(await assertDistributionAuthorized("c-1")).toMatchObject({ ok: false, status: 404 });
  });

  const casos: [string, () => void][] = [
    ["campaign no aprobado", () => prismaMock.campaign.findUnique.mockResolvedValue(row({ status: "pending_approval" }))],
    ["sin snapshot", () => prismaMock.campaign.findUnique.mockResolvedValue(row({}, null))],
    ["snapshot no aprobado", () => prismaMock.campaign.findUnique.mockResolvedValue(row({}, { status: "pending_approval" }))],
    ["aprobado por otro", () => prismaMock.campaign.findUnique.mockResolvedValue(row({}, { approved_by_user_id: "otro" }))],
    ["sin aprobador", () => prismaMock.campaign.findUnique.mockResolvedValue(row({}, { approved_by_user_id: null }))],
    ["hash distinto", () => math.snapshotEntriesHash.mockReturnValue("alterado")],
    ["suma distinta", () => prismaMock.campaign.findUnique.mockResolvedValue(row({}, { total_customers_amount: D("101") }))],
    [
      "no pagable",
      () => payable.assertCampaignPayable.mockResolvedValue({ ok: false, status: 409, error: "Hay un retiro pendiente de Blend." }),
    ],
  ];
  it.each(casos)("409 si %s", async (_n, setup) => {
    setup();
    const r = await assertDistributionAuthorized("c-1");
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(!r.ok && r.error).toMatch(/^Distribución no autorizada: /);
  });

  it("incluye el motivo de payable", async () => {
    payable.assertCampaignPayable.mockResolvedValue({ ok: false, status: 409, error: "Hay un retiro pendiente de Blend." });
    const r = await assertDistributionAuthorized("c-1");
    expect(!r.ok && r.error).toContain("retiro pendiente");
  });
});
