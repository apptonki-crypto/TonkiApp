/**
 * Prueba de crear campaign contra una base MySQL **local**.
 *
 *   npm run campaigns:check
 *
 * Usa la lógica real (`createCampaign`) con Horizon simulado. Crea un negocio y un local de
 * prueba y los borra al terminar. Se niega a correr si DATABASE_URL no apunta a localhost.
 */
import { randomUUID } from "node:crypto";

import { addDays, todayKey } from "src/lib/ads/days";
import { createCampaign } from "src/lib/campaigns/create";
import { assertCampaignPayable } from "src/lib/campaigns/payable";
import { assertDistributionAuthorized } from "src/lib/campaigns/distribution";
import { reconcileCampaign } from "src/lib/campaigns/reconcile";
import { createCampaignSchema } from "src/lib/campaigns/schemas";
import { approveCampaignSnapshot, freezeCampaignSnapshot } from "src/lib/campaigns/snapshot";
import prisma from "src/lib/db";
import { Prisma } from "src/generated/prisma/client";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("Solo corre contra una base local (DATABASE_URL en localhost).");
  process.exit(1);
}
const ISSUER = `G${"B".repeat(55)}`;
process.env.CAMPAIGN_ASSET = `USDC:${ISSUER}`;
process.env.ADS_WALLET_ADDRESS ||= `G${"T".repeat(55)}`;

const N = 20;
const run = randomUUID().slice(0, 8);
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => results.push({ name, ok, detail });
const deps = { checkDestination: async () => "ok" as const };

async function main() {
  const today = todayKey(new Date());
  const admin = await prisma.user.create({
    data: { name: `QA campaign ${run}`, type: "admin", status: "active", wallet_address: `G${"W".repeat(55)}` },
  });
  const est = await prisma.establishment.create({ data: { admin_id: admin.user_id, name: `Local QA ${run}` } });
  const extraUserIds: string[] = [];
  const input = (over: Record<string, unknown> = {}) =>
    createCampaignSchema.parse({
      name: "QA campaign",
      budget_amount: "250.5",
      start_day: addDays(today, 1),
      end_day: addDays(today, 10),
      max_winners: 20,
      min_qualified_visits: 2,
      idempotency_key: `qa-camp-${run}`,
      ...over,
    });

  try {
    // 1. N creaciones a la vez con la misma llave → un campaign.
    const burst = await Promise.all(Array.from({ length: N }, () => createCampaign(admin.user_id, input(), deps)));
    const ids = new Set(burst.map((r) => (r.ok ? r.campaign.campaign_id : `error:${r.status}`)));
    const rows = await prisma.campaign.count({ where: { admin_id: admin.user_id } });
    check(`Misma llave × ${N}`, rows === 1 && ids.size === 1, `${rows} fila(s), ${ids.size} id(s), ${burst.filter((r) => r.ok && r.created).length} creado(s)`);

    // 2. Guarda presupuesto, emisor, fechas, tienda y reglas tal cual.
    const saved = await prisma.campaign.findFirstOrThrow({ where: { admin_id: admin.user_id } });
    check(
      "Datos guardados",
      saved.budget_amount.toFixed(7) === "250.5000000" &&
        saved.asset_issuer === ISSUER &&
        saved.establishment_id === est.establishment_id &&
        saved.min_qualified_visits === 2 &&
        saved.status === "awaiting_funding",
      `presupuesto ${saved.budget_amount.toFixed(7)} ${saved.asset_code}, emisor ${saved.asset_issuer === ISSUER ? "correcto" : "otro"}, estado ${saved.status}`
    );

    // 3. Otro emisor: se rechaza sin crear.
    const wrong = await createCampaign(admin.user_id, input({ idempotency_key: `qa-wrong-${run}`, asset_issuer: `G${"Z".repeat(55)}` }), deps);
    check("Otro emisor rechazado", !wrong.ok && wrong.status === 400, wrong.ok ? "aceptado" : `${wrong.status}`);

    // 4. Con anuncio: la cuota es una AdBooking aparte; el presupuesto no cambia. N a la vez → 1 anuncio.
    const withAd = await Promise.all(
      Array.from({ length: N }, () =>
        createCampaign(admin.user_id, input({ idempotency_key: `qa-ad-${run}`, ad: { title: "QA anuncio", end_day: addDays(today, 3) } }), deps)
      )
    );
    const first = withAd.find((r) => r.ok);
    const campId = first?.ok ? first.campaign.campaign_id : "";
    const [ads, camp, ledger] = await Promise.all([
      prisma.adBooking.findMany({ where: { campaign_id: campId } }),
      prisma.campaign.findUnique({ where: { campaign_id: campId } }),
      prisma.campaignLedgerEntry.count({ where: { campaign_id: campId } }),
    ]);
    check(
      "Cuota del anuncio aparte",
      ads.length === 1 && camp?.budget_amount.toFixed(7) === "250.5000000" && ledger === 0 && ads[0].pay_asset_code !== camp?.asset_code,
      `${ads.length} anuncio(s) de ${ads[0]?.amount.toFixed(7)} ${ads[0]?.pay_asset_code}; presupuesto ${camp?.budget_amount.toFixed(7)} ${camp?.asset_code}; ${ledger} movimientos en el ledger`
    );

    // Se marca el campaign como terminado directamente (bypass de validación, es prueba).
    await prisma.campaign.update({
      where: { campaign_id: campId },
      data: { status: "active", end_day: addDays(today, -1), start_day: addDays(today, -11) },
    });
    const entry = (kind: string, amount: string, status: string, key: string) => ({
      campaign_id: campId,
      kind,
      amount: new Prisma.Decimal(amount),
      asset_code: "USDC",
      asset_issuer: ISSUER,
      network: "testnet",
      status,
      idempotency_key: `qa-led-${key}-${run}`,
    });

    // 5. Conciliación cuadra.
    await prisma.campaignLedgerEntry.createMany({
      data: [
        entry("deposit", "250.5", "confirmed", "dep"),
        entry("supply", "-250.5", "confirmed", "sup"),
        entry("withdraw", "260.5", "confirmed", "wd"),
        entry("fee", "-2", "confirmed", "fee"),
        entry("realized_yield", "10", "confirmed", "ry"),
      ],
    });
    const ok5 = await reconcileCampaign(campId);
    const pay5 = await assertCampaignPayable(campId);
    check(
      "Conciliación cuadra",
      ok5.ok &&
        ok5.reconciliation.status === "ok" &&
        ok5.campaign_status === "reconciled" &&
        ok5.reconciliation.shortfall === "0.0000000" &&
        ok5.reconciliation.net_yield === "8.0000000" &&
        pay5.ok,
      ok5.ok
        ? `${ok5.reconciliation.status}/${ok5.campaign_status}, faltante ${ok5.reconciliation.shortfall}, rendimiento neto ${ok5.reconciliation.net_yield}, pagable ${pay5.ok}`
        : `${ok5.status} ${ok5.error}`
    );

    // 6. Faltante bloquea el pago.
    await prisma.campaignLedgerEntry.create({ data: entry("realized_yield", "5", "confirmed", "extra") });
    const r6 = await reconcileCampaign(campId);
    const pay6 = await assertCampaignPayable(campId);
    check(
      "Faltante bloquea el pago",
      r6.ok && r6.reconciliation.status === "blocked" && r6.campaign_status === "blocked" && !pay6.ok && pay6.status === 409,
      r6.ok ? `${r6.reconciliation.status}/${r6.campaign_status}, faltante ${r6.reconciliation.shortfall}, pago ${pay6.ok ? "permitido" : pay6.status}` : `${r6.status} ${r6.error}`
    );

    // 7. Retiro pendiente bloquea.
    await prisma.campaignLedgerEntry.deleteMany({ where: { idempotency_key: `qa-led-extra-${run}` } });
    await prisma.campaignLedgerEntry.create({ data: entry("withdraw", "1", "pending", "wdp") });
    const r7 = await reconcileCampaign(campId);
    const pay7 = await assertCampaignPayable(campId);
    check(
      "Retiro pendiente bloquea",
      r7.ok && r7.reconciliation.status === "blocked" && /retiro pendiente/i.test(r7.reconciliation.reason ?? "") && !pay7.ok && pay7.status === 409,
      r7.ok ? `${r7.reconciliation.status}, motivo "${r7.reconciliation.reason}", pago ${pay7.ok ? "permitido" : pay7.status}` : `${r7.status} ${r7.error}`
    );

    // 8. Concurrencia: N conciliaciones a la vez → una sola fila de conciliación.
    await prisma.campaignLedgerEntry.deleteMany({ where: { idempotency_key: `qa-led-wdp-${run}` } });
    const conc = await Promise.all(Array.from({ length: N }, () => reconcileCampaign(campId)));
    const recRows = await prisma.campaignReconciliation.count({ where: { campaign_id: campId } });
    check(
      `Conciliar × ${N}`,
      conc.every((r) => r.ok) && recRows === 1,
      `${conc.filter((r) => r.ok).length}/${N} ok, ${recRows} fila(s) de conciliación`
    );

    // --- Cierre y aprobación (casos 9–14): campaign nuevo, con clientes y cargos reales ---
    const est2 = await prisma.establishment.create({ data: { admin_id: admin.user_id, name: `Local QA 2 ${run}` } });
    const mkCustomer = async (n: number, wallet: boolean) => {
      const u = await prisma.user.create({
        data: {
          name: `QA cliente ${run} ${n}`,
          type: "user",
          status: "active",
          ...(wallet ? { wallet_address: `G${String.fromCharCode(64 + n).repeat(55)}` } : {}),
        },
      });
      extraUserIds.push(u.user_id);
      return u;
    };
    const c1 = await mkCustomer(3, true);
    const c2 = await mkCustomer(4, true);
    const c3 = await mkCustomer(5, true);
    const cNoWallet = await mkCustomer(6, false);
    const otherAdmin = await prisma.user.create({
      data: { name: `QA otro negocio ${run}`, type: "admin", status: "active", wallet_address: `G${"H".repeat(55)}` },
    });
    extraUserIds.push(otherAdmin.user_id);

    const created9 = await createCampaign(admin.user_id, input({ idempotency_key: `qa-snap-${run}` }), deps);
    if (!created9.ok) throw new Error(`No se pudo crear el campaign del cierre: ${created9.status}`);
    const snapCampId = created9.campaign.campaign_id;
    await prisma.campaign.update({
      where: { campaign_id: snapCampId },
      data: {
        start_day: addDays(today, -10),
        end_day: today,
        status: "active",
        criteria: "visits",
        max_winners: 2,
        min_qualified_visits: 1,
      },
    });
    const snapEntry = (kind: string, amount: string, key: string) => ({
      campaign_id: snapCampId,
      kind,
      amount: new Prisma.Decimal(amount),
      asset_code: "USDC",
      asset_issuer: ISSUER,
      network: "testnet",
      status: "confirmed",
      idempotency_key: `qa-snap-led-${key}-${run}`,
    });
    await prisma.campaignLedgerEntry.createMany({
      data: [
        snapEntry("deposit", "100", "dep"),
        snapEntry("supply", "-100", "sup"),
        snapEntry("withdraw", "104", "wd"),
        snapEntry("fee", "-1", "fee"),
        snapEntry("realized_yield", "4", "ry"),
      ],
    });
    let tokenN = 0;
    const charge = (establishmentId: string, userId: string, paidAt: string) =>
      prisma.charge.create({
        data: {
          establishment_id: establishmentId,
          admin_id: admin.user_id,
          amount: new Prisma.Decimal("100"),
          cashback_percent: 5,
          token: `qa-${run}-${++tokenN}`,
          expires_at: new Date(`${addDays(today, 30)}T00:00:00Z`),
          status: "credited",
          claimed_by_user_id: userId,
          pay_confirmed_at: new Date(paidAt),
        },
      });
    const at = (daysAgo: number, hhmm: string) => `${addDays(today, -daysAgo)}T${hhmm}:00Z`;
    // cliente 1: dos cargos el mismo día local (10:00 y 17:00 CDMX) + otro día.
    await charge(est.establishment_id, c1.user_id, at(5, "16:00"));
    await charge(est.establishment_id, c1.user_id, at(5, "23:00"));
    await charge(est.establishment_id, c1.user_id, at(4, "18:00"));
    // cliente 2: un cargo.
    await charge(est.establishment_id, c2.user_id, at(3, "18:00"));
    // cliente 3: solo compró en el otro local.
    for (const d of [6, 5, 4]) await charge(est2.establishment_id, c3.user_id, at(d, "18:00"));
    // cliente sin wallet: una visita.
    await charge(est.establishment_id, cNoWallet.user_id, at(2, "18:00"));

    // 9. No se puede cerrar antes de que termine.
    const early = await freezeCampaignSnapshot(snapCampId, { adminId: admin.user_id });
    check("Cierre anticipado rechazado", !early.ok && early.status === 409, early.ok ? "aceptado" : `${early.status}`);

    await prisma.campaign.update({ where: { campaign_id: snapCampId }, data: { end_day: addDays(today, -1) } });
    const rec9 = await reconcileCampaign(snapCampId);
    check("Conciliación del cierre", rec9.ok && rec9.reconciliation.status === "ok", rec9.ok ? rec9.reconciliation.status : `${rec9.status} ${rec9.error}`);

    // 10. Elegibles congelados.
    const f10 = await freezeCampaignSnapshot(snapCampId, { adminId: admin.user_id });
    let hash10 = "";
    if (f10.ok) {
      const s = f10.snapshot;
      hash10 = s.entries_hash;
      const e1 = s.entries.find((e) => e.user_id === c1.user_id);
      const e2 = s.entries.find((e) => e.user_id === c2.user_id);
      const sum = s.entries.reduce((acc, e) => acc.plus(e.amount), new Prisma.Decimal(0));
      check(
        "Elegibles congelados",
        f10.created &&
          e1?.qualified_visits === 2 &&
          e2?.qualified_visits === 1 &&
          !s.entries.some((e) => e.user_id === c3.user_id || e.user_id === cNoWallet.user_id) &&
          s.total_customers_amount === "100.0000000" &&
          s.merchant_amount === "3.0000000" &&
          sum.toFixed(7) === s.total_customers_amount,
        `${s.entries.length} elegible(s), visitas c1=${e1?.qualified_visits} c2=${e2?.qualified_visits}, clientes ${s.total_customers_amount}, comercio ${s.merchant_amount}, suma ${sum.toFixed(7)}`
      );
    } else {
      check("Elegibles congelados", false, `${f10.status} ${f10.error}`);
    }

    // 11. Congelado no cambia aunque haya nuevos cargos.
    await charge(est.establishment_id, c2.user_id, at(1, "18:00"));
    const f11 = await freezeCampaignSnapshot(snapCampId, { adminId: admin.user_id });
    check(
      "Congelado no cambia",
      f10.ok && f11.ok && !f11.created && f11.snapshot.snapshot_id === f10.snapshot.snapshot_id && f11.snapshot.entries_hash === f10.snapshot.entries_hash,
      f11.ok ? `created ${f11.created}, mismo id ${f10.ok && f11.snapshot.snapshot_id === f10.snapshot.snapshot_id}` : `${f11.status} ${f11.error}`
    );

    // 12. Aprobación no autorizada.
    const wrongAdmin = await approveCampaignSnapshot(snapCampId, { adminId: otherAdmin.user_id, entriesHash: hash10 });
    const wrongHash = await approveCampaignSnapshot(snapCampId, { adminId: admin.user_id, entriesHash: "0".repeat(64) });
    const authBefore = await assertDistributionAuthorized(snapCampId);
    check(
      "Aprobación no autorizada",
      !wrongAdmin.ok && wrongAdmin.status === 404 && !wrongHash.ok && wrongHash.status === 409 && !authBefore.ok && authBefore.status === 409,
      `otro negocio ${wrongAdmin.ok ? "aceptado" : wrongAdmin.status}, hash incorrecto ${wrongHash.ok ? "aceptado" : wrongHash.status}, distribución sin aprobar ${authBefore.ok ? "autorizada" : authBefore.status}`
    );

    // 13. Aprobado por el comercio.
    const ap = await approveCampaignSnapshot(snapCampId, { adminId: admin.user_id, entriesHash: hash10 });
    const authAfter = await assertDistributionAuthorized(snapCampId);
    check(
      "Aprobado por el comercio",
      ap.ok && ap.snapshot.status === "approved" && authAfter.ok,
      ap.ok ? `estado ${ap.snapshot.status}, distribución ${authAfter.ok ? "autorizada" : authAfter.status}` : `${ap.status} ${ap.error}`
    );

    // 14. Alteración detectada.
    const firstEntry = await prisma.campaignSnapshotEntry.findFirstOrThrow({ where: { snapshot: { campaign_id: snapCampId } } });
    await prisma.campaignSnapshotEntry.updateMany({
      where: { entry_id: firstEntry.entry_id },
      data: { amount: firstEntry.amount.plus(1) },
    });
    const tampered = await assertDistributionAuthorized(snapCampId);
    check("Alteración detectada", !tampered.ok && tampered.status === 409, tampered.ok ? "autorizada" : `${tampered.status} ${tampered.error}`);
  } finally {
    await prisma.campaignSnapshotEntry.deleteMany({ where: { snapshot: { campaign: { admin_id: admin.user_id } } } });
    await prisma.campaignSnapshot.deleteMany({ where: { campaign: { admin_id: admin.user_id } } });
    await prisma.charge.deleteMany({ where: { establishment: { admin_id: admin.user_id } } });
    await prisma.campaignReconciliation.deleteMany({ where: { campaign: { admin_id: admin.user_id } } });
    await prisma.campaignLedgerEntry.deleteMany({ where: { campaign: { admin_id: admin.user_id } } });
    await prisma.adBooking.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.campaign.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.establishment.deleteMany({ where: { admin_id: admin.user_id } });
    if (extraUserIds.length) await prisma.user.deleteMany({ where: { user_id: { in: extraUserIds } } });
    await prisma.user.delete({ where: { user_id: admin.user_id } });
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
