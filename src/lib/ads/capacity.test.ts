import { describe, expect, it, vi } from "vitest";

import { assertCapacity, SlotFullError } from "./capacity";

const NOW = new Date("2026-12-13T18:00:00Z");

function fakeTx(taken: { start_day: string; end_day: string }[]) {
  return {
    $queryRaw: vi.fn(),
    adBooking: { findMany: vi.fn(async () => taken) },
  } as unknown as Parameters<typeof assertCapacity>[0] & {
    $queryRaw: ReturnType<typeof vi.fn>;
    adBooking: { findMany: ReturnType<typeof vi.fn> };
  };
}

const range = { placementId: "pl-1", from: "2026-12-15", to: "2026-12-17", now: NOW };

describe("assertCapacity", () => {
  it("sin capacidad no bloquea ni consulta", async () => {
    const tx = fakeTx([]);
    await assertCapacity(tx, { ...range, capacity: null });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.adBooking.findMany).not.toHaveBeenCalled();
  });

  it("bloquea la fila del placement antes de contar", async () => {
    const tx = fakeTx([{ start_day: "2026-12-15", end_day: "2026-12-15" }]);
    await assertCapacity(tx, { ...range, capacity: 2 });
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.adBooking.findMany.mock.invocationCallOrder[0]
    );
  });

  it("un solo día lleno basta para rechazar", async () => {
    const tx = fakeTx([
      { start_day: "2026-12-17", end_day: "2026-12-17" },
      { start_day: "2026-12-17", end_day: "2026-12-20" },
    ]);
    await expect(assertCapacity(tx, { ...range, capacity: 2 })).rejects.toBeInstanceOf(SlotFullError);
  });

  it("deja fuera la propia reserva cuando se pide", async () => {
    const tx = fakeTx([]);
    await assertCapacity(tx, { ...range, capacity: 1, excludeBookingId: "bk-1" });
    expect(tx.adBooking.findMany.mock.calls[0][0].where.NOT).toEqual({ booking_id: "bk-1" });
  });
});
