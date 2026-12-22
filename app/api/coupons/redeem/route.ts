import { z } from "zod";

import { logAndRespondAuthInfrastructureError } from "src/lib/api/authRouteCatch";
import { parseRequestJson } from "src/lib/api/readJsonSafely";
import { requireActiveMemberAdminSession } from "src/lib/api/requireActiveAdmin";
import { requireActiveStaffSession } from "src/lib/api/requireActiveStaff";
import { apiError, apiSuccess } from "src/lib/api/response";
import { getSessionUserId } from "src/lib/auth/session";
import { redeemCoupon, type RedeemActor } from "src/lib/coupons/redeem";
import prisma from "src/lib/db";

const bodySchema = z.object({ code: z.string().min(1).max(40) });

/** El negocio o un mesero canjea un cupón de cliente (un solo uso). */
export async function POST(req: Request) {
  try {
    const userId = await getSessionUserId();
    if (!userId) return apiError("No autenticado", 401);
    const user = await prisma.user.findUnique({ where: { user_id: userId }, select: { type: true } });

    let actor: RedeemActor;
    if (user?.type === "admin") {
      const gate = await requireActiveMemberAdminSession();
      if (!gate.ok) return gate.response;
      actor = { userId: gate.userId, adminId: gate.userId };
    } else if (user?.type === "staff") {
      const gate = await requireActiveStaffSession();
      if (!gate.ok) return gate.response;
      actor = { userId: gate.userId, adminId: gate.adminId, establishmentId: gate.establishmentId };
    } else {
      return apiError("Solo el negocio o sus meseros canjean cupones.", 403);
    }

    const parsed = bodySchema.safeParse(await parseRequestJson(req));
    if (!parsed.success) return apiError("Datos inválidos", 400);
    const r = await redeemCoupon(parsed.data.code, actor);
    if (!r.ok) return apiError(r.error, r.status);
    return apiSuccess({ coupon: r.coupon });
  } catch (err) {
    const infra = logAndRespondAuthInfrastructureError("[api/coupons/redeem POST]", err);
    if (infra) return infra;
    return apiError("No se pudo canjear el cupón", 500);
  }
}
