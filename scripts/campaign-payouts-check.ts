/**
 * Prueba de los pagos on-chain (tarjeta #6) contra MySQL **local** y la **testnet** real, de
 * punta a punta: fondeo → supply a Blend → withdraw y conciliación → snapshot → aprobación →
 * pagos a clientes y al comercio.
 *
 *   npm run campaigns:payouts-check
 *
 * Cuentas desechables: la wallet de campaigns, el comercio (fondeado con el faucet de Blend) y
 * tres clientes; uno sin línea de confianza al principio. Comprueba que nadie cobre dos veces
 * aunque dos jobs corran a la vez, se pierda la respuesta de la red o una transacción firmada
 * nunca llegue. Imprime hashes, balances y enlaces como evidencia. Borra sus filas al terminar.
 * Se niega a correr si DATABASE_URL no apunta a localhost.
 */
import { randomUUID } from "node:crypto";

import { Asset, Horizon, Keypair, Memo, Networks, Operation, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";

import { Prisma } from "src/generated/prisma/client";
import { addDays, todayKey } from "src/lib/ads/days";
import { blendCampaignAsset, readBlendConfig } from "src/lib/blend/config";
import { createBlendPoolClient } from "src/lib/blend/pool";
import { runCampaignBlendJob, supplyCampaignToBlend } from "src/lib/campaigns/blend";
import { createCampaign } from "src/lib/campaigns/create";
import { campaignDepositMemo, recordCampaignDeposit } from "src/lib/campaigns/deposit";
import { createHorizonPayoutSender, listCampaignPayouts, runCampaignPayoutJob, type PayoutSender } from "src/lib/campaigns/payouts";
import { createCampaignSchema } from "src/lib/campaigns/schemas";
import { approveCampaignSnapshot, freezeCampaignSnapshot } from "src/lib/campaigns/snapshot";
import prisma from "src/lib/db";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("Solo corre contra una base local (DATABASE_URL en localhost).");
  process.exit(1);
}
const blend = readBlendConfig();
if (blend.networkPassphrase !== Networks.TESTNET || !blend.faucetUrl) {
  console.error("Solo corre en testnet con el faucet de Blend.");
  process.exit(1);
}
process.env.CAMPAIGN_ASSET = blendCampaignAsset(blend);
const USDC = new Asset("USDC", blend.usdcIssuer);
const horizon = new Horizon.Server(blend.horizonUrl);
const EXPLORER = "https://stellar.expert/explorer/testnet";

const run = randomUUID().slice(0, 8);
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "OK  " : "FALLA"} ${name}: ${detail}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function friendbot(kp: Keypair) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
}
async function submit(kp: Keypair, build: (b: TransactionBuilder) => TransactionBuilder): Promise<string> {
  const account = await horizon.loadAccount(kp.publicKey());
  const tx = build(new TransactionBuilder(account, { fee: "1000", networkPassphrase: blend.networkPassphrase })).setTimeout(60).build();
  tx.sign(kp);
  return (await horizon.submitTransaction(tx)).hash;
}
const trust = (kp: Keypair) => submit(kp, (b) => b.addOperation(Operation.changeTrust({ asset: USDC })));
async function usdc(address: string): Promise<Prisma.Decimal> {
  const acc = await horizon.loadAccount(address);
  const line = acc.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && "asset_issuer" in b && b.asset_issuer === blend.usdcIssuer);
  return new Prisma.Decimal(line ? line.balance : "0");
}
async function faucet(kp: Keypair) {
  for (let i = 0; i < 3; i++) {
    const body = (await (await fetch(`${blend.faucetUrl}/getAssets?userId=${kp.publicKey()}`)).text()).trim();
    if (/^AAAA/.test(body)) {
      const tx = new Transaction(xdr.TransactionEnvelope.fromXDR(body, "base64"), blend.networkPassphrase);
      tx.sign(kp);
      await horizon.submitTransaction(tx);
      return;
    }
    await sleep(3000);
  }
  throw new Error("El faucet de Blend no respondió con una transacción");
}

async function main() {
  const tonki = Keypair.random();
  const merchant = Keypair.random();
  const customers = [Keypair.random(), Keypair.random(), Keypair.random()];
  await Promise.all([tonki, merchant, ...customers].map(friendbot));
  await Promise.all([trust(tonki), trust(customers[0]), trust(customers[1])]); // el 3.º, sin trustline
  await faucet(merchant);
  console.log(`wallet de campaigns: ${tonki.publicKey()}`);
  console.log(`comercio:            ${merchant.publicKey()}`);
  customers.forEach((c, i) => console.log(`cliente ${i + 1}:           ${c.publicKey()}${i === 2 ? " (sin trustline)" : ""}`));
  console.log("");

  const blendDeps = { client: createBlendPoolClient(blend, tonki), config: blend };
  const realSender = createHorizonPayoutSender("testnet", tonki, blend.horizonUrl);
  const today = todayKey(new Date());

  const admin = await prisma.user.create({
    data: { name: `QA pagos ${run}`, type: "admin", status: "active", wallet_address: merchant.publicKey() },
  });
  const est = await prisma.establishment.create({ data: { admin_id: admin.user_id, name: `Local QA pagos ${run}` } });
  const users = await Promise.all(
    customers.map((c, i) =>
      prisma.user.create({ data: { name: `QA cliente pagos ${run} ${i + 1}`, type: "user", status: "active", wallet_address: c.publicKey() } })
    )
  );

  try {
    // Campaign de 100 USDC, fondeado y en Blend un rato (para que genere rendimiento).
    const created = await createCampaign(
      admin.user_id,
      createCampaignSchema.parse({
        name: `QA pagos ${run}`,
        establishment_id: est.establishment_id,
        budget_amount: "100",
        start_day: addDays(today, 1),
        end_day: addDays(today, 10),
        criteria: "visits",
        max_winners: 10,
        min_qualified_visits: 1,
        idempotency_key: `qa-pay-${run}`,
      }),
      { checkDestination: async () => "ok" as const }
    );
    if (!created.ok) throw new Error(`createCampaign ${created.status}: ${created.error}`);
    const id = created.campaign.campaign_id;
    const dep = await submit(merchant, (b) =>
      b.addOperation(Operation.payment({ destination: tonki.publicKey(), asset: USDC, amount: "100" })).addMemo(Memo.text(campaignDepositMemo(id)))
    );
    await recordCampaignDeposit(admin.user_id, id, dep, { wallet: tonki.publicKey() });
    const sup = await supplyCampaignToBlend(id, blendDeps);
    if (!sup.ok || sup.action !== "supplied") throw new Error(`supply: ${JSON.stringify(sup)}`);
    await sleep(90_000);

    // Visitas dentro de la ventana: cliente 1 dos días, clientes 2 y 3 un día.
    await prisma.campaign.update({ where: { campaign_id: id }, data: { start_day: addDays(today, -5), end_day: addDays(today, -1) } });
    let n = 0;
    const charge = (userId: string, daysAgo: number) =>
      prisma.charge.create({
        data: {
          establishment_id: est.establishment_id,
          admin_id: admin.user_id,
          amount: new Prisma.Decimal("100"),
          cashback_percent: 5,
          token: `qa-pay-${run}-${++n}`,
          expires_at: new Date(`${addDays(today, 30)}T00:00:00Z`),
          status: "credited",
          claimed_by_user_id: userId,
          pay_confirmed_at: new Date(`${addDays(today, -daysAgo)}T18:00:00Z`),
        },
      });
    await charge(users[0].user_id, 3);
    await charge(users[0].user_id, 2);
    await charge(users[1].user_id, 3);
    await charge(users[2].user_id, 2);

    // Withdraw + conciliación (job de Blend), snapshot y aprobación del comercio.
    const job = await runCampaignBlendJob(blendDeps);
    const camp = await prisma.campaign.findUniqueOrThrow({ where: { campaign_id: id }, select: { status: true, reconciliation: true } });
    if (job.withdrawn !== 1 || camp.status !== "reconciled") throw new Error(`withdraw: ${JSON.stringify(job)} ${camp.status}`);
    const frozen = await freezeCampaignSnapshot(id, { adminId: admin.user_id });
    if (!frozen.ok) throw new Error(`snapshot ${frozen.status}: ${frozen.error}`);
    const approved = await approveCampaignSnapshot(id, { adminId: admin.user_id, entriesHash: frozen.snapshot.entries_hash });
    if (!approved.ok) throw new Error(`aprobación ${approved.status}: ${approved.error}`);
    const snap = frozen.snapshot;
    const owed = new Map(snap.entries.map((e) => [e.wallet_address, new Prisma.Decimal(e.amount)]));
    owed.set(merchant.publicKey(), new Prisma.Decimal(snap.merchant_amount));
    console.log(
      `retirado de Blend ${camp.reconciliation?.actual_amount.toFixed(7)}; reparto: ` +
        snap.entries.map((e) => `cliente ${customers.findIndex((c) => c.publicKey() === e.wallet_address) + 1} ${e.amount}`).join(", ") +
        `, comercio ${snap.merchant_amount}\n`
    );
    // Un pago por cliente con monto y uno al comercio si hay rendimiento positivo; el 3.º espera trustline.
    const expected = snap.entries.filter((e) => new Prisma.Decimal(e.amount).gt(0)).length + (new Prisma.Decimal(snap.merchant_amount).gt(0) ? 1 : 0);
    const sendable = expected - 1;
    const wallets = [...customers.map((c) => c.publicKey()), merchant.publicKey()];
    const before = new Map(await Promise.all(wallets.map(async (w) => [w, await usdc(w)] as const)));
    const tonkiBefore = await usdc(tonki.publicKey());

    // 1. Dos jobs a la vez y la respuesta de la red se pierde: se paga una vez y queda `sent`.
    const lossy: PayoutSender = {
      ...realSender,
      submit: async (env) => {
        await realSender.submit(env);
        return { result: "unknown", error: "respuesta perdida (simulado)" };
      },
    };
    const [j1, j2] = await Promise.all([runCampaignPayoutJob({ sender: lossy }), runCampaignPayoutJob({ sender: lossy })]);
    const afterLossy = await prisma.campaignPayout.findMany({ where: { campaign_id: id }, select: { status: true, wallet_address: true } });
    check(
      "Dos jobs a la vez, respuesta perdida",
      // Cada pago enviable lo tomó exactamente un job; se preparó una sola vez.
      afterLossy.length === expected &&
        afterLossy.filter((p) => p.status === "sent").length === sendable &&
        j1.sent + j2.sent === sendable &&
        j1.prepared + j2.prepared === 1,
      `pagos ${afterLossy.length}; sent ${afterLossy.filter((p) => p.status === "sent").length}; job1 ${JSON.stringify(j1)}; job2 ${JSON.stringify(j2)}`
    );
    const noTrust = await prisma.campaignPayout.findFirst({ where: { campaign_id: id, wallet_address: customers[2].publicKey() } });
    check("Cliente sin trustline: no se envía", noTrust?.status === "pending" && /confianza/.test(noTrust.last_error ?? ""), `${noTrust?.status}: ${noTrust?.last_error}`);

    // 2. La siguiente corrida los encuentra en Horizon y los confirma sin reenviar. Si los dos jobs
    //    usaron la misma secuencia, alguno no entró (tx_bad_seq): ese espera a vencer.
    await sleep(6000);
    const j3 = await runCampaignPayoutJob({ sender: realSender });
    check(
      "Job confirma lo enviado sin reenviar",
      j3.confirmed >= 1 && j3.confirmed + j3.waiting === sendable && j3.sent === 0 && j3.blocked === 1,
      JSON.stringify(j3)
    );

    // 3. El cliente 3 agrega la trustline. Se firma su pago pero nunca llega a la red.
    await trust(customers[2]);
    const dropping: PayoutSender = { ...realSender, submit: async () => ({ result: "unknown", error: "nunca enviado (simulado)" }) };
    const j4 = await runCampaignPayoutJob({ sender: dropping });
    const j5 = await runCampaignPayoutJob({ sender: realSender });
    check(
      "Firmado y nunca enviado: espera, no reintenta",
      j4.sent === 1 && j5.waiting >= 1 && j5.confirmed === 0 && j5.sent === 0,
      `job4 ${JSON.stringify(j4)}; job5 ${JSON.stringify(j5)}`
    );
    // Pasado el vencimiento ya no puede entrar a la red: se reintenta con otra transacción.
    await sleep(65_000);
    // Ya venció de verdad (60 s); se adelantan los dos relojes para no esperar también el margen.
    const ahead = (d: Date) => new Date(d.getTime() + 3 * 60_000);
    const later: PayoutSender = { ...realSender, latestLedgerClosedAt: async () => ahead(await realSender.latestLedgerClosedAt()) };
    const j6 = await runCampaignPayoutJob({ sender: later, now: () => ahead(new Date()) });
    check("Vencido → se reintenta y se paga", j6.released >= 1 && j6.confirmed === j6.released, JSON.stringify(j6));

    // 4. Cada quien recibió exactamente lo suyo, una vez.
    await sleep(3000);
    for (const [i, w] of wallets.entries()) {
      const got = (await usdc(w)).minus(before.get(w) ?? 0);
      const label = i < 3 ? `cliente ${i + 1}` : "comercio";
      check(`Recibió exactamente lo suyo (${label})`, got.eq(owed.get(w) ?? -1), `debía ${(owed.get(w) ?? new Prisma.Decimal(0)).toFixed(7)}, recibió ${got.toFixed(7)}`);
    }
    check(
      "Rendimiento neto positivo al comercio",
      new Prisma.Decimal(snap.merchant_amount).gt(0) && (await usdc(merchant.publicKey())).minus(before.get(merchant.publicKey()) ?? 0).eq(snap.merchant_amount),
      `rendimiento ${snap.merchant_amount} USDC`
    );
    const paidOut = tonkiBefore.minus(await usdc(tonki.publicKey()));
    const ledger = await prisma.campaignLedgerEntry.findMany({ where: { campaign_id: id, kind: { in: ["payout_customer", "payout_merchant"] } } });
    const ledgerSum = ledger.reduce((a, e) => a.plus(e.amount), new Prisma.Decimal(0)).abs();
    const finalCamp = await prisma.campaign.findUniqueOrThrow({ where: { campaign_id: id }, select: { status: true } });
    check(
      "Ledger = lo que salió de la wallet, campaign paid",
      ledger.length === expected && ledgerSum.eq(paidOut) && finalCamp.status === "paid",
      `${ledger.length} filas, ${ledgerSum.toFixed(7)} en ledger, ${paidOut.toFixed(7)} salieron, estado ${finalCamp.status}`
    );

    // 5. Repetir el job no paga nada más.
    const j7 = await runCampaignPayoutJob({ sender: realSender });
    check("Job repetido no paga nada", j7.confirmed === 0 && j7.sent === 0 && j7.prepared === 0, JSON.stringify(j7));

    // Evidencia: recibos.
    const receipts = await listCampaignPayouts(id, admin.user_id);
    console.log("\nRecibos:");
    for (const p of receipts?.payouts ?? []) console.log(`  ${p.recipient_type.padEnd(8)} ${p.amount} USDC → ${p.wallet_address.slice(0, 8)}…  ${p.status}  ${p.explorer_url}`);
    console.log(`\nwallet de campaigns: ${EXPLORER}/account/${tonki.publicKey()}`);
  } finally {
    const mine = { campaign: { admin_id: admin.user_id } };
    await prisma.campaignPayout.deleteMany({ where: mine });
    await prisma.campaignSnapshotEntry.deleteMany({ where: { snapshot: mine } });
    await prisma.campaignSnapshot.deleteMany({ where: mine });
    await prisma.campaignReconciliation.deleteMany({ where: mine });
    await prisma.campaignLedgerEntry.deleteMany({ where: mine });
    await prisma.charge.deleteMany({ where: { establishment: { admin_id: admin.user_id } } });
    await prisma.adBooking.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.campaign.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.establishment.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.user.deleteMany({ where: { user_id: { in: [admin.user_id, ...users.map((u) => u.user_id)] } } });
    await prisma.$disconnect();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} comprobaciones OK`);
  if (failed) process.exitCode = 1;
}

main().catch(async (e: unknown) => {
  console.error("FALLO:", e instanceof Error ? (e.stack ?? e.message) : e);
  await prisma.$disconnect();
  process.exitCode = 1;
});
