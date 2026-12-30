import { describe, expect, it } from "vitest";
import { Prisma } from "src/generated/prisma/client";
import {
  buildSnapshot,
  campaignVisitStats,
  snapshotEntriesHash,
  type CampaignCharge,
  type CampaignVisitStats,
} from "src/lib/campaigns/snapshot-math";

const D = (v: string | number) => new Prisma.Decimal(v);
const SCOPE = { establishmentId: "e1", startDay: "2026-12-01", endDay: "2026-12-31" };

function charge(over: Partial<CampaignCharge> & { at: string }): CampaignCharge {
  const { at, ...rest } = over;
  return {
    user_id: "u1",
    establishment_id: "e1",
    amount: D(100),
    points: 10,
    credited_at: new Date(at),
    ...rest,
  };
}

describe("campaignVisitStats", () => {
  it("dos compras el mismo día local cuentan una visita", () => {
    // 10:00 y 22:00 CDMX (UTC-6)
    const r = campaignVisitStats(
      [charge({ at: "2026-12-20T16:00:00Z" }), charge({ at: "2026-12-21T04:00:00Z" })],
      SCOPE
    );
    expect(r).toHaveLength(1);
    expect(r[0].visits).toBe(1);
  });

  it("23:30 y 00:30 locales del día siguiente son dos visitas", () => {
    const r = campaignVisitStats(
      [charge({ at: "2026-12-21T05:30:00Z" }), charge({ at: "2026-12-21T06:30:00Z" })],
      SCOPE
    );
    expect(r[0].visits).toBe(2);
  });

  it("otra tienda cuenta cero y fuera de fechas no cuenta", () => {
    const r = campaignVisitStats(
      [
        charge({ at: "2026-12-10T18:00:00Z", establishment_id: "e2" }),
        charge({ at: "2026-11-30T18:00:00Z", user_id: "u2" }),
        charge({ at: "2027-01-01T18:00:00Z", user_id: "u3" }),
      ],
      SCOPE
    );
    expect(r).toEqual([]);
  });

  it("suma tonkis y spent y respeta los bordes inclusivos", () => {
    const r = campaignVisitStats(
      [
        charge({ at: "2026-12-01T18:00:00Z", amount: D("10.105"), points: 3 }),
        charge({ at: "2026-12-31T18:00:00Z", amount: D("20.2"), points: 4 }),
      ],
      SCOPE
    );
    expect(r[0]).toMatchObject({ visits: 2, tonkis: 7, spent: 30.31 });
  });
});

const stat = (user_id: string, visits: number, tonkis = 10, spent = 100): CampaignVisitStats => ({
  user_id,
  visits,
  tonkis,
  spent,
});
const wallet = (id: string) => ({ user_id: id, wallet_address: `G${id}` });
const base = {
  criteria: "visits" as const,
  maxWinners: 10,
  minQualifiedVisits: 1,
  principal: D(100),
  netYield: D(0),
};

describe("buildSnapshot", () => {
  it("min visitas filtra y sin wallet no es elegible", () => {
    const s = buildSnapshot({
      ...base,
      minQualifiedVisits: 2,
      stats: [stat("a", 3), stat("b", 1), stat("c", 5), stat("d", 4)],
      customers: [wallet("a"), wallet("b"), { user_id: "c", wallet_address: "  " }, { user_id: "d", wallet_address: null }],
    });
    expect(s.entries.map((e) => e.user_id)).toEqual(["a"]);
  });

  it("respeta maxWinners y el criterio", () => {
    const s = buildSnapshot({
      ...base,
      criteria: "spent",
      maxWinners: 2,
      stats: [stat("a", 5, 10, 50), stat("b", 1, 10, 300), stat("c", 1, 10, 200)],
      customers: [wallet("a"), wallet("b"), wallet("c")],
    });
    expect(s.entries.map((e) => [e.user_id, e.rank])).toEqual([["b", 1], ["c", 2]]);
  });

  it("suma exacta con polvo al rank 1 (100 entre 3 iguales)", () => {
    const s = buildSnapshot({
      ...base,
      stats: [stat("a", 1), stat("b", 1), stat("c", 1)],
      customers: [wallet("a"), wallet("b"), wallet("c")],
    });
    expect(s.entries[0].amount.toFixed(7)).toBe("33.3333334");
    expect(s.entries[1].amount.toFixed(7)).toBe("33.3333333");
    const sum = s.entries.reduce((a, e) => a.plus(e.amount), D(0));
    expect(sum.eq(s.total_customers_amount)).toBe(true);
    expect(s.total_customers_amount.eq(100)).toBe(true);
  });

  it("netYield negativo reduce a clientes y nunca baja de 0", () => {
    const common = { ...base, stats: [stat("a", 1)], customers: [wallet("a")] };
    const s = buildSnapshot({ ...common, netYield: D(-5) });
    expect(s.total_customers_amount.eq(95)).toBe(true);
    expect(s.merchant_amount.eq(0)).toBe(true);
    const z = buildSnapshot({ ...common, netYield: D(-500) });
    expect(z.total_customers_amount.eq(0)).toBe(true);
  });

  it("netYield positivo va al comercio", () => {
    const s = buildSnapshot({
      ...base,
      netYield: D(7),
      stats: [stat("a", 1)],
      customers: [wallet("a")],
    });
    expect(s.total_customers_amount.eq(100)).toBe(true);
    expect(s.merchant_amount.eq(7)).toBe(true);
  });

  it("sin elegibles todo el pool va al comercio", () => {
    const s = buildSnapshot({ ...base, netYield: D(7), stats: [stat("a", 1)], customers: [] });
    expect(s.entries).toEqual([]);
    expect(s.total_customers_amount.eq(0)).toBe(true);
    expect(s.merchant_amount.eq(107)).toBe(true);
    const neg = buildSnapshot({ ...base, netYield: D(-500), stats: [], customers: [] });
    expect(neg.merchant_amount.eq(0)).toBe(true);
  });
});

describe("snapshotEntriesHash", () => {
  const snap = () =>
    buildSnapshot({
      ...base,
      stats: [stat("a", 3), stat("b", 2), stat("c", 1)],
      customers: [wallet("a"), wallet("b"), wallet("c")],
    });

  it("es estable ante reordenar el arreglo", () => {
    const s = snap();
    expect(snapshotEntriesHash([...s.entries].reverse())).toBe(s.entries_hash);
  });

  it("cambia si cambia un monto o una wallet", () => {
    const s = snap();
    const amt = s.entries.map((e, i) => (i === 1 ? { ...e, amount: e.amount.plus("0.0000001") } : e));
    const wal = s.entries.map((e, i) => (i === 2 ? { ...e, wallet_address: "Gotra" } : e));
    expect(snapshotEntriesHash(amt)).not.toBe(s.entries_hash);
    expect(snapshotEntriesHash(wal)).not.toBe(s.entries_hash);
  });
});
