/**
 * Prueba de concurrencia de la reserva de anuncios contra una base MySQL **local**.
 *
 *   npm run ads:concurrency
 *
 * Lanza muchas peticiones a la vez contra la lógica real (`createAdBooking`, `settleAdBooking`,
 * `recordAdEvents`, `loadStrip`) y revisa en la base que no se sobrevenda, no se cobre doble y no
 * se cuenten eventos repetidos. Horizon se simula: no toca la red.
 * Crea un negocio, un local y un placement de prueba, y los borra al terminar.
 * Se niega a correr si DATABASE_URL no apunta a localhost.
 */
import { randomUUID } from "node:crypto";

import { Prisma } from "src/generated/prisma/client";
import { createAdBooking } from "src/lib/ads/booking";
import { addDays, todayKey } from "src/lib/ads/days";
import { listLiveAds } from "src/lib/ads/queries";
import { loadAdminAdStats } from "src/lib/ads/stats";
import { loadStrip } from "src/lib/ads/strip";
import { recordAdEvents } from "src/lib/ads/tracking";
import { createAdBookingSchema } from "src/lib/ads/schemas";
import { settleAdBooking } from "src/lib/ads/settle";
import prisma from "src/lib/db";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("Solo corre contra una base local (DATABASE_URL en localhost).");
  process.exit(1);
}
process.env.ADS_WALLET_ADDRESS ||= `G${"T".repeat(55)}`;

const N = 20;
const run = randomUUID().slice(0, 8);
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => results.push({ name, ok, detail });

const deps = { checkDestination: async () => "ok" as const };
const paid = { verify: async () => ({ ok: true as const, paid: new Prisma.Decimal("999") }) };
const hash = () => randomUUID().replace(/-/g, "").padEnd(64, "0").slice(0, 64);

async function main() {
  const today = todayKey(new Date());
  const start = addDays(today, 2);
  const end = addDays(today, 4);

  const admin = await prisma.user.create({
    data: { name: `QA anuncios ${run}`, type: "admin", status: "active" },
  });
  const est = await prisma.establishment.create({
    data: { admin_id: admin.user_id, name: `Local QA ${run}` },
  });
  const viewer = await prisma.user.create({
    data: { name: `QA cliente ${run}`, type: "user", status: "active" },
  });
  const capped = await prisma.adPlacement.create({
    data: { code: `qa_cap_${run}`, name: "QA con límite", price_per_day: new Prisma.Decimal("1"), capacity_per_day: 3 },
  });

  const input = (over: Record<string, unknown>) =>
    createAdBookingSchema.parse({ start_day: start, end_day: end, title: "QA", ...over });

  try {
    // 1. Doble clic masivo: N peticiones con la misma llave → una sola reserva.
    const key = `qa-same-${run}`;
    const same = await Promise.all(
      Array.from({ length: N }, () => createAdBooking(admin.user_id, input({ idempotency_key: key }), deps))
    );
    const ids = new Set(same.map((r) => (r.ok ? r.booking.booking_id : `error:${r.status}`)));
    const rows = await prisma.adBooking.count({ where: { admin_id: admin.user_id, idempotency_key: key } });
    check("Misma llave × " + N, rows === 1 && ids.size === 1, `${rows} fila(s), ${ids.size} id(s) distintos`);

    // 2. Sin límite: N compras distintas a la vez → N reservas (se pagan por cantidad).
    const many = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        createAdBooking(admin.user_id, input({ idempotency_key: `qa-many-${run}-${i}` }), deps)
      )
    );
    check("Sin límite: " + N + " compras", many.every((r) => r.ok), `${many.filter((r) => r.ok).length} creadas`);

    // 3. Con límite 3: N compras a la vez → exactamente 3, el resto 409.
    const cap = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        createAdBooking(
          admin.user_id,
          input({ placement_code: capped.code, idempotency_key: `qa-cap-${run}-${i}` }),
          deps
        )
      )
    );
    const capOk = cap.filter((r) => r.ok).length;
    const cap409 = cap.filter((r) => !r.ok && r.status === 409).length;
    const capRows = await prisma.adBooking.count({ where: { placement_id: capped.placement_id } });
    check("Con límite 3, " + N + " a la vez", capOk === 3 && cap409 === N - 3 && capRows === 3, `${capOk} creadas, ${cap409} rechazadas (409), ${capRows} en la base`);

    // 4. N confirmaciones a la vez del mismo pago → una sola escritura, todas responden éxito.
    const target = same[0].ok ? same[0].booking.booking_id : "";
    const h1 = hash();
    const settles = await Promise.all(
      Array.from({ length: N }, () => settleAdBooking(admin.user_id, target, h1, paid))
    );
    const confirmed = await prisma.adBooking.findUnique({ where: { booking_id: target } });
    check(
      "Mismo pago confirmado × " + N,
      settles.every((r) => r.ok) && confirmed?.status === "confirmed" && confirmed.pay_tx_hash === h1,
      `${settles.filter((r) => r.ok).length} éxitos, estado ${confirmed?.status}`
    );

    // 5. Un mismo hash para dos reservas a la vez → solo una queda pagada.
    const [a, b] = many.slice(0, 2).map((r) => (r.ok ? r.booking.booking_id : ""));
    const h2 = hash();
    const pair = await Promise.all([
      settleAdBooking(admin.user_id, a, h2, paid),
      settleAdBooking(admin.user_id, b, h2, paid),
    ]);
    const withH2 = await prisma.adBooking.count({ where: { pay_tx_hash: h2 } });
    check("Un hash, dos reservas", withH2 === 1 && pair.filter((r) => r.ok).length === 1, `${withH2} reserva con ese hash; respuestas ${pair.map((r) => (r.ok ? 200 : r.status)).join(", ")}`);

    // 6. Solo las confirmadas salen, y solo dentro de sus fechas.
    const live = (day: string) =>
      listLiveAds("feed_sponsored_strip", day).then((l) => l.filter((x) => x.establishment_id === est.establishment_id).length);
    const [before, first, last, after] = await Promise.all([
      live(addDays(start, -1)),
      live(start),
      live(end),
      live(addDays(end, 1)),
    ]);
    check("Confirmadas dentro de sus fechas", before === 0 && first === 2 && last === 2 && after === 0, `antes ${before}, primer día ${first}, último día ${last}, después ${after} (2 confirmadas, ${N - 1} sin pagar)`);

    // 7. Tarea 3: un anuncio confirmado vivo hoy y otro sin pagar en las mismas fechas.
    const strip = await prisma.adPlacement.findUniqueOrThrow({ where: { code: "feed_sponsored_strip" } });
    const liveRow = (key: string, status: string) =>
      prisma.adBooking.create({
        data: {
          placement_id: strip.placement_id,
          establishment_id: est.establishment_id,
          admin_id: admin.user_id,
          start_day: today,
          end_day: today,
          days: 1,
          price_per_day: new Prisma.Decimal("1"),
          amount: new Prisma.Decimal("1"),
          title: `QA vivo ${key}`,
          status,
          hold_expires_at: new Date(Date.now() + 30 * 60_000),
          idempotency_key: `qa-live-${run}-${key}`,
          pay_confirmed_at: status === "confirmed" ? new Date() : null,
        },
      });
    const liveAd = await liveRow("ok", "confirmed");
    const unpaidAd = await liveRow("unpaid", "awaiting_payment");

    const seen = await loadStrip("feed_sponsored_strip", viewer.user_id, 20);
    const mine = seen.ads.map((a) => a.booking_id);
    check("Tira: solo elegibles", mine.includes(liveAd.booking_id) && !mine.includes(unpaidAd.booking_id), `confirmada ${mine.includes(liveAd.booking_id) ? "sí" : "no"}, sin pagar ${mine.includes(unpaidAd.booking_id) ? "sí" : "no"}`);

    // 8. N impresiones iguales a la vez → una fila; el clic cuenta aparte; lo no vigente se ignora.
    const imp = { booking_id: liveAd.booking_id, type: "impression" as const };
    const burst = await Promise.all(Array.from({ length: N }, () => recordAdEvents(viewer.user_id, [imp, imp])));
    await recordAdEvents(viewer.user_id, [{ booking_id: liveAd.booking_id, type: "click" }]);
    const ownView = await recordAdEvents(admin.user_id, [imp]);
    const unpaid = await recordAdEvents(viewer.user_id, [{ booking_id: unpaidAd.booking_id, type: "impression" }]);
    const rowsByType = await prisma.adEvent.groupBy({
      by: ["type"],
      where: { booking_id: liveAd.booking_id },
      _count: { _all: true },
    });
    const n = (t: string) => rowsByType.find((r) => r.type === t)?._count._all ?? 0;
    const recorded = burst.reduce((s, r) => s + r.recorded, 0);
    check(
      "Impresión × " + N * 2 + " a la vez",
      n("impression") === 1 && n("click") === 1 && recorded === 1,
      `${n("impression")} impresión, ${n("click")} clic en la base; ${recorded} guardada(s) entre ${N} peticiones`
    );
    check("No cuentan: propio negocio ni sin pagar", ownView.ignored === 1 && unpaid.ignored === 1, `propio ${ownView.ignored ? "ignorado" : "contado"}, sin pagar ${unpaid.ignored ? "ignorado" : "contado"}`);

    const stats = await loadAdminAdStats(admin.user_id, { from: today, to: today });
    const st = stats.bookings.find((x) => x.booking_id === liveAd.booking_id);
    const pl = stats.placements.find((x) => x.placement_id === strip.placement_id);
    check("Métricas por placement", st?.impressions === 1 && st.clicks === 1 && pl?.impressions === 1, `reserva ${st?.impressions}/${st?.clicks}, placement ${pl?.impressions}/${pl?.clicks}, CTR ${st?.ctr}`);
  } finally {
    await prisma.adEvent.deleteMany({ where: { booking: { admin_id: admin.user_id } } });
    await prisma.adBooking.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.adPlacement.delete({ where: { placement_id: capped.placement_id } });
    await prisma.establishment.delete({ where: { establishment_id: est.establishment_id } });
    await prisma.user.deleteMany({ where: { user_id: { in: [admin.user_id, viewer.user_id] } } });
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
