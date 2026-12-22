/**
 * Prueba del job de reactivación y del canje de cupones contra una base MySQL **local**.
 *
 *   npm run coupons:check
 *
 * Usa la lógica real (`runReactivationJob`, `redeemCoupon`, `setPromoOptIn`) con `now` simulado.
 * Crea negocios, locales y clientes de prueba y los borra al terminar. El job procesa toda la base
 * local, así que antes de cada corrida se borra su JobRun de ese día (solo días de prueba, en el pasado).
 * Se niega a correr si DATABASE_URL no apunta a localhost.
 */
import { randomUUID } from "node:crypto";

import { addDays, todayKey } from "src/lib/ads/days";
import { REACTIVATION_JOB_NAME } from "src/lib/coupons/config";
import { setPromoOptIn } from "src/lib/coupons/optin";
import { redeemCoupon } from "src/lib/coupons/redeem";
import { runReactivationJob } from "src/lib/coupons/reactivation-job";
import prisma from "src/lib/db";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("Solo corre contra una base local (DATABASE_URL en localhost).");
  process.exit(1);
}

const N = 20;
const run = randomUUID().slice(0, 8);
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => results.push({ name, ok, detail });
/** Mediodía de la Ciudad de México de ese día (cae en el mismo día local). */
const at = (day: string) => new Date(`${day}T18:00:00Z`);

async function main() {
  // Los días de prueba quedan en el pasado para no chocar con la corrida real de hoy.
  const D = addDays(todayKey(new Date()), -90);
  const testDays = new Set<string>();
  const runJob = async (day: string) => {
    testDays.add(day);
    await prisma.jobRun.deleteMany({ where: { job_name: REACTIVATION_JOB_NAME, run_day: day } });
    return runReactivationJob({ now: at(day) });
  };

  const admin = await prisma.user.create({
    data: { name: `QA cupones ${run}`, type: "admin", status: "active" },
  });
  const otherAdmin = await prisma.user.create({
    data: { name: `QA otro negocio ${run}`, type: "admin", status: "active" },
  });
  const est1 = await prisma.establishment.create({ data: { admin_id: admin.user_id, name: `Local QA ${run}` } });
  const est2 = await prisma.establishment.create({ data: { admin_id: admin.user_id, name: `Local QA 2 ${run}` } });
  const customerIds: string[] = [];
  const mkCustomer = async (label: string) => {
    const u = await prisma.user.create({ data: { name: `QA cliente ${run} ${label}`, type: "user", status: "active" } });
    customerIds.push(u.user_id);
    return u;
  };
  const visit = (userId: string, establishmentId: string, day: string) =>
    prisma.establishmentCheckIn.create({ data: { user_id: userId, establishment_id: establishmentId, day } });
  const couponsOf = (userId: string) => prisma.coupon.findMany({ where: { user_id: userId }, orderBy: { created_at: "asc" } });

  try {
    const c1 = await mkCustomer("1");
    const cX = await mkCustomer("X");
    const cY = await mkCustomer("Y");
    const cOut = await mkCustomer("opt-out");
    const cNone = await mkCustomer("sin opt-in");
    const cOther = await mkCustomer("otra tienda");
    for (const c of [c1, cX, cY, cOut, cNone]) await visit(c.user_id, est1.establishment_id, D);
    await visit(cOther.user_id, est2.establishment_id, D);
    for (const c of [c1, cX, cY, cOther]) await setPromoOptIn(c.user_id, est1.establishment_id, true);
    await setPromoOptIn(cOut.user_id, est1.establishment_id, true);
    await setPromoOptIn(cOut.user_id, est1.establishment_id, false);

    // 1. Día 14 sin cupón.
    await runJob(addDays(D, 15));
    const n1 = (await couponsOf(c1.user_id)).length;
    check("Día 14 sin cupón", n1 === 0, `${n1} cupón(es) con 14 días completos sin visita`);

    // 2. Día 15 un cupón.
    await runJob(addDays(D, 16));
    const cp2 = await couponsOf(c1.user_id);
    const msgs2 = await prisma.inboxMessage.count({ where: { user_id: c1.user_id } });
    check(
      "Día 15 un cupón",
      cp2.length === 1 && cp2[0].status === "issued" && cp2[0].establishment_id === est1.establishment_id && msgs2 === 1,
      `${cp2.length} cupón(es) ${cp2[0]?.status ?? "-"}, ${msgs2} mensaje(s) en el inbox`
    );

    // 3. Sin duplicados al reintentar (corrida marcada failed y 5 corridas en paralelo).
    await prisma.jobRun.updateMany({ where: { job_name: REACTIVATION_JOB_NAME, run_day: addDays(D, 16) }, data: { status: "failed" } });
    await runReactivationJob({ now: at(addDays(D, 16)) });
    const dayPar = addDays(D, 17);
    testDays.add(dayPar);
    await prisma.jobRun.deleteMany({ where: { job_name: REACTIVATION_JOB_NAME, run_day: dayPar } });
    await Promise.all(Array.from({ length: 5 }, () => runReactivationJob({ now: at(dayPar) })));
    const cp3 = await couponsOf(c1.user_id);
    const eps3 = await prisma.inactivityEpisode.count({ where: { user_id: c1.user_id } });
    const msgs3 = await prisma.inboxMessage.count({ where: { user_id: c1.user_id } });
    check("Sin duplicados al reintentar", cp3.length === 1 && eps3 === 1 && msgs3 === 1, `${cp3.length} cupón(es), ${eps3} episodio(s), ${msgs3} mensaje(s)`);

    // 4. Nada tras opt-out ni sin opt-in.
    const [nOut, nNone] = await Promise.all([couponsOf(cOut.user_id), couponsOf(cNone.user_id)]);
    check("Nada tras opt-out", nOut.length === 0 && nNone.length === 0, `con opt-out ${nOut.length}, sin opt-in ${nNone.length}`);

    // 6. Otra tienda no cuenta.
    const nOther = await couponsOf(cOther.user_id);
    check("Otra tienda no cuenta", nOther.length === 0, `${nOther.length} cupón(es)`);

    // 7. Cupón de un solo uso (el cupón de X, canjeado el día 17 simulado, aún vigente).
    const [cpX] = await couponsOf(cX.user_id);
    const actor = { userId: admin.user_id, adminId: admin.user_id };

    // 8. Canje de otro negocio (antes de canjear, con el cupón aún emitido).
    const foreign = await redeemCoupon(cpX.code, { userId: otherAdmin.user_id, adminId: otherAdmin.user_id }, at(dayPar));
    check("Canje de otro negocio", !foreign.ok && foreign.status === 404, foreign.ok ? "canjeado" : `${foreign.status} ${foreign.error}`);

    const burst = await Promise.all(Array.from({ length: N }, () => redeemCoupon(cpX.code, actor, at(dayPar))));
    const oks = burst.filter((r) => r.ok).length;
    const conflicts = burst.filter((r) => !r.ok && r.status === 409).length;
    const again = await redeemCoupon(cpX.code, actor, at(dayPar));
    check(
      "Cupón de un solo uso",
      oks === 1 && conflicts === N - 1 && !again.ok && again.status === 409 && /ya se usó/.test(again.error),
      `${N} a la vez: ${oks} ok, ${conflicts} con 409; luego ${again.ok ? "canjeado" : `${again.status} ${again.error}`}`
    );

    // 9. Cupón vencido.
    const [cpY] = await couponsOf(cY.user_id);
    const late = await redeemCoupon(cpY.code, actor, new Date(cpY.expires_at.getTime() + 1000));
    check("Cupón vencido", !late.ok && late.status === 409, late.ok ? "canjeado" : `${late.status} ${late.error}`);

    // 5. Nueva visita reinicia el reloj.
    const D2 = addDays(D, 18);
    await visit(c1.user_id, est1.establishment_id, D2);
    await runJob(addDays(D2, 15));
    const n5a = (await couponsOf(c1.user_id)).length;
    await runJob(addDays(D2, 16));
    const n5b = (await couponsOf(c1.user_id)).length;
    const eps5 = await prisma.inactivityEpisode.count({ where: { user_id: c1.user_id } });
    check(
      "Nueva visita reinicia el reloj",
      n5a === 1 && n5b === 2 && eps5 === 2,
      `con 14 días completos ${n5a} cupón(es); con 15 ${n5b} cupón(es), ${eps5} episodio(s)`
    );
  } finally {
    const users = [...customerIds, otherAdmin.user_id, admin.user_id];
    const estIds = [est1.establishment_id, est2.establishment_id];
    await prisma.inboxMessage.deleteMany({ where: { user_id: { in: users } } });
    await prisma.coupon.deleteMany({ where: { OR: [{ user_id: { in: users } }, { establishment_id: { in: estIds } }] } });
    await prisma.inactivityEpisode.deleteMany({ where: { OR: [{ user_id: { in: users } }, { establishment_id: { in: estIds } }] } });
    await prisma.promoOptIn.deleteMany({ where: { OR: [{ user_id: { in: users } }, { establishment_id: { in: estIds } }] } });
    await prisma.establishmentCheckIn.deleteMany({ where: { OR: [{ user_id: { in: users } }, { establishment_id: { in: estIds } }] } });
    await prisma.jobRun.deleteMany({ where: { job_name: REACTIVATION_JOB_NAME, run_day: { in: [...testDays] } } });
    await prisma.establishment.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.user.deleteMany({ where: { user_id: { in: users } } });
    await prisma.$disconnect();
  }

  for (const r of results) console.log(`${r.ok ? "OK  " : "FALLA"} ${r.name}: ${r.detail}`);
  if (results.some((r) => !r.ok)) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
