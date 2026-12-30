import { describe, expect, it } from "vitest";

import { loyaltyScore, rankLoyalty } from "./ranking";

const row = (user_id: string, visits: number, tonkis: number, spent: number) => ({ user_id, visits, tonkis, spent });

describe("ranking de loyalty", () => {
  it("el criterio decide el puntaje", () => {
    const s = row("u", 3, 50, 120.5);
    expect(loyaltyScore("visits", s)).toBe(3);
    expect(loyaltyScore("tonkis", s)).toBe(50);
    expect(loyaltyScore("spent", s)).toBe(120.5);
  });

  it("ordena, recorta al límite, numera y saca a los de puntaje 0", () => {
    const r = rankLoyalty([row("a", 1, 0, 0), row("b", 5, 0, 0), row("c", 0, 9, 0), row("d", 3, 0, 0)], "visits", 2);
    expect(r.map((x) => [x.user_id, x.rank, x.score])).toEqual([
      ["b", 1, 5],
      ["d", 2, 3],
    ]);
  });

  it("empates se resuelven igual siempre: visitas, Tonkis y luego id", () => {
    const rows = [row("z", 2, 10, 100), row("y", 3, 10, 100), row("x", 3, 20, 100), row("w", 3, 20, 100)];
    expect(rankLoyalty(rows, "spent", 10).map((x) => x.user_id)).toEqual(["w", "x", "y", "z"]);
    expect(rankLoyalty([...rows].reverse(), "spent", 10).map((x) => x.user_id)).toEqual(["w", "x", "y", "z"]);
  });
});
