import prisma from "src/lib/db";

import { normalizeCouponCode } from "./code";

/** Admin: adminId = userId. Mesero: su negocio y su local. */
export type RedeemActor = { userId: string; adminId: string; establishmentId?: string | null };

export type RedeemResult =
  | {
      ok: true;
      coupon: {
        coupon_id: string;
        code: string;
        title: string;
        benefit: string;
        redeemed_at: string;
        establishment_id: string;
      };
    }
  | { ok: false; status: 400 | 404 | 409; error: string };

const NOT_FOUND = "Ese cupón no existe.";
const USED = "Ese cupón ya se usó.";
const EXPIRED = "Ese cupón ya venció.";

/** Canjea un cupón en el local. Un solo uso: el update condicional resuelve las carreras. */
export async function redeemCoupon(
  code: string,
  actor: RedeemActor,
  now: Date = new Date(),
): Promise<RedeemResult> {
  const normalized = normalizeCouponCode(code);
  if (!normalized) return { ok: false, status: 400, error: "El código del cupón no es válido." };

  const coupon = await prisma.coupon.findUnique({
    where: { code: normalized },
    select: {
      coupon_id: true,
      code: true,
      title: true,
      benefit: true,
      status: true,
      expires_at: true,
      establishment_id: true,
      establishment: { select: { admin_id: true } },
    },
  });
  if (
    !coupon ||
    coupon.establishment.admin_id !== actor.adminId ||
    (actor.establishmentId && coupon.establishment_id !== actor.establishmentId)
  ) {
    return { ok: false, status: 404, error: NOT_FOUND };
  }

  if (coupon.status === "redeemed") return { ok: false, status: 409, error: USED };

  if (coupon.status === "expired" || coupon.expires_at.getTime() <= now.getTime()) {
    if (coupon.status === "issued") {
      await prisma.coupon.updateMany({
        where: { coupon_id: coupon.coupon_id, status: "issued" },
        data: { status: "expired" },
      });
    }
    return { ok: false, status: 409, error: EXPIRED };
  }

  const res = await prisma.coupon.updateMany({
    where: { coupon_id: coupon.coupon_id, status: "issued", expires_at: { gt: now } },
    data: { status: "redeemed", redeemed_at: now, redeemed_by_user_id: actor.userId },
  });
  if (res.count === 0) return { ok: false, status: 409, error: USED };

  return {
    ok: true,
    coupon: {
      coupon_id: coupon.coupon_id,
      code: coupon.code,
      title: coupon.title,
      benefit: coupon.benefit,
      redeemed_at: now.toISOString(),
      establishment_id: coupon.establishment_id,
    },
  };
}
