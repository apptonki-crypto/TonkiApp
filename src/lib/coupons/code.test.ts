import { describe, expect, it } from "vitest";

import { COUPON_CODE_ALPHABET, generateCouponCode, normalizeCouponCode } from "./code";

describe("generateCouponCode", () => {
  it("10 caracteres del alfabeto", () => {
    for (let i = 0; i < 50; i++) {
      const c = generateCouponCode();
      expect(c).toHaveLength(10);
      for (const ch of c) expect(COUPON_CODE_ALPHABET).toContain(ch);
    }
  });

  it("rechaza bytes sesgados (255) y usa los siguientes", () => {
    let calls = 0;
    const fake = (n: number) => {
      calls++;
      // Primera tanda: todo 255 (rechazado). Segunda: ceros → primer carácter del alfabeto.
      return Buffer.alloc(n, calls === 1 ? 255 : 0);
    };
    expect(generateCouponCode(fake)).toBe(COUPON_CODE_ALPHABET[0].repeat(10));
    expect(calls).toBe(2);
  });

  it("el byte 247 se acepta y el 248 se rechaza", () => {
    const mixed = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 248 : 247)));
    const c = generateCouponCode(mixed);
    expect(c).toBe(COUPON_CODE_ALPHABET[247 % 31].repeat(10));
  });
});

describe("normalizeCouponCode", () => {
  it("normaliza mayúsculas, espacios y guiones", () => {
    expect(normalizeCouponCode("abcd-efgh 23")).toBe("ABCDEFGH23");
    expect(normalizeCouponCode("  ABCDEFGH23 ")).toBe("ABCDEFGH23");
  });
  it("inválidos dan null", () => {
    expect(normalizeCouponCode("")).toBeNull();
    expect(normalizeCouponCode("ABC")).toBeNull();
    expect(normalizeCouponCode("ABCDEFGH230")).toBeNull();
    expect(normalizeCouponCode("ABCDEFGH0O")).toBeNull();
    expect(normalizeCouponCode("ABCDEFGH2!")).toBeNull();
  });
});
