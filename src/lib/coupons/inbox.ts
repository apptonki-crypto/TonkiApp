import prisma from "src/lib/db";

export type InboxItem = {
  message_id: string;
  kind: string;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
  coupon: null | {
    code: string;
    benefit: string;
    establishment_id: string;
    establishment_name: string;
    expires_at: string;
    status: "issued" | "redeemed" | "expired";
  };
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

/** Mensajes del cliente, los más nuevos primero. Un cupón emitido ya vencido se muestra como "expired". */
export async function listInbox(
  userId: string,
  opts: { limit?: number; now?: Date } = {}
): Promise<InboxItem[]> {
  const now = opts.now ?? new Date();
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const rows = await prisma.inboxMessage.findMany({
    where: { user_id: userId },
    orderBy: { created_at: "desc" },
    take: limit,
    include: {
      coupon: {
        select: {
          code: true,
          benefit: true,
          establishment_id: true,
          expires_at: true,
          status: true,
          establishment: { select: { name: true } },
        },
      },
    },
  });
  return rows.map((m) => {
    const c = m.coupon;
    let coupon: InboxItem["coupon"] = null;
    if (c) {
      const status =
        c.status === "issued" && c.expires_at.getTime() <= now.getTime()
          ? "expired"
          : (c.status as "issued" | "redeemed" | "expired");
      coupon = {
        code: c.code,
        benefit: c.benefit,
        establishment_id: c.establishment_id,
        establishment_name: c.establishment.name,
        expires_at: c.expires_at.toISOString(),
        status,
      };
    }
    return {
      message_id: m.message_id,
      kind: m.kind,
      title: m.title,
      body: m.body,
      read_at: m.read_at ? m.read_at.toISOString() : null,
      created_at: m.created_at.toISOString(),
      coupon,
    };
  });
}

/** Marca un mensaje como leído. true si el mensaje es del usuario (aunque ya estuviera leído). */
export async function markInboxRead(
  userId: string,
  messageId: string,
  now: Date = new Date()
): Promise<boolean> {
  const r = await prisma.inboxMessage.updateMany({
    where: { message_id: messageId, user_id: userId, read_at: null },
    data: { read_at: now },
  });
  if (r.count > 0) return true;
  const exists = await prisma.inboxMessage.findFirst({
    where: { message_id: messageId, user_id: userId },
    select: { message_id: true },
  });
  return !!exists;
}
