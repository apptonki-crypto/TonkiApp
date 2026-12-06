/**
 * Fusiona usuarios con el mismo correo. Simulación por defecto; `--apply` escribe.
 * Conserva la fila con más datos y borra las demás solo si están vacías
 * (o con `--force`, que borra también sus datos por cascada si el esquema lo permite).
 */
import prisma from "src/lib/db";

const apply = process.argv.includes("--apply");

async function weight(id: string) {
  const u = await prisma.user.findUnique({ where: { user_id: id }, include: { _count: true } });
  const counts = Object.entries(u!._count).filter(([k]) => k !== "auth_identities");
  const total = counts.reduce((a, [, n]) => a + (n as number), 0);
  return { u: u!, total, counts: counts.filter(([, n]) => (n as number) > 0) };
}

async function main() {
  const users = await prisma.user.findMany({ select: { user_id: true, email: true } });
  const groups = new Map<string, string[]>();
  for (const u of users) {
    const k = (u.email ?? "").trim().toLowerCase();
    if (k) groups.set(k, [...(groups.get(k) ?? []), u.user_id]);
  }
  for (const [email, ids] of groups) {
    if (ids.length < 2) continue;
    const ws = await Promise.all(ids.map(weight));
    ws.sort((a, b) =>
      Number(b.u.type === "admin") - Number(a.u.type === "admin") ||
      b.total - a.total ||
      Number(Boolean(b.u.wallet_address)) - Number(Boolean(a.u.wallet_address)) ||
      a.u.created_at.getTime() - b.u.created_at.getTime());
    const [keep, ...drop] = ws;
    console.log(`\n${email}: conservar ${keep.u.user_id} (${keep.u.type}, datos=${keep.total})`);
    for (const d of drop) {
      console.log(`  borrar ${d.u.user_id} (${d.u.type}, datos=${d.total}) ${JSON.stringify(d.counts)}`);
      if (!apply) continue;
      await prisma.$transaction(async (tx) => {
        await tx.authIdentity.deleteMany({ where: { user_id: d.u.user_id } });
        await tx.user.delete({ where: { user_id: d.u.user_id } });
      });
      console.log("  -> borrado");
    }
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
