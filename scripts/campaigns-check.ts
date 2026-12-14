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
import { reconcileCampaign } from "src/lib/campaigns/reconcile";
import { createCampaignSchema } from "src/lib/campaigns/schemas";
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
  } finally {
    await prisma.campaignReconciliation.deleteMany({ where: { campaign: { admin_id: admin.user_id } } });
    await prisma.campaignLedgerEntry.deleteMany({ where: { campaign: { admin_id: admin.user_id } } });
    await prisma.adBooking.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.campaign.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.establishment.delete({ where: { establishment_id: est.establishment_id } });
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
