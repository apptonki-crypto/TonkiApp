import { z } from "zod";

import prisma from "src/lib/db";
import { apiError, apiSuccess } from "src/lib/api/response";
import { getSessionFromCookies } from "src/lib/auth/session";

const postIdParamSchema = z.string().uuid();

export async function POST(
  _req: Request,
  context: { params: Promise<{ postId: string }> }
) {
  try {
    const session = await getSessionFromCookies();
    if (!session) {
      return apiError("No autenticado", 401);
    }

    const account = await prisma.user.findUnique({
      where: { user_id: session.userId },
      select: { status: true },
    });
    if (!account || account.status !== "active") {
      return apiError("Cuenta suspendida", 403);
    }

    const { postId } = await context.params;
    const pid = postIdParamSchema.safeParse(postId);
    if (!pid.success) {
      return apiError("Post inválido", 400);
    }

    const post = await prisma.post.findUnique({
      where: { post_id: pid.data },
      select: { post_id: true },
    });
    if (!post) {
      return apiError("Publicación no encontrada", 404);
    }

    // Una vista por cuenta y publicación: el insert con PK compuesta es el dedupe.
    const inserted = await prisma.postView.createMany({
      data: [{ post_id: pid.data, user_id: session.userId }],
      skipDuplicates: true,
    });

    if (inserted.count > 0) {
      // SQL crudo para no tocar `updated_at` (@updatedAt marcaría "Editado").
      await prisma.$executeRaw`
        UPDATE \`Post\` SET \`view_count\` = \`view_count\` + 1 WHERE \`post_id\` = ${pid.data}
      `;
    }

    const row = await prisma.post.findUnique({
      where: { post_id: pid.data },
      select: { view_count: true },
    });

    return apiSuccess({ view_count: row?.view_count ?? 0 });
  } catch {
    return apiError("Error al registrar vista", 500);
  }
}
