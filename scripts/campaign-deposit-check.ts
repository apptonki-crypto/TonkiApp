/**
 * Prueba del fondeo de campaigns (tarjeta #3) contra MySQL **local** y la **testnet** real.
 *
 *   npm run campaigns:deposit-check
 *
 * Crea dos cuentas desechables de testnet: la wallet de campaigns de Tonki (con trustline al
 * USDC de Blend) y un negocio (fondeado con el faucet de Blend). El negocio hace transferencias
 * reales con memo y se comprueba la lógica real: registrar por hash, idempotencia, hash usado en
 * otro campaign, memo equivocado, detección por el job y activación al cubrir el presupuesto.
 * Borra sus filas al terminar. Se niega a correr si DATABASE_URL no apunta a localhost.
 */
import { randomUUID } from "node:crypto";

import {
  Asset,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

import { addDays, todayKey } from "src/lib/ads/days";
import { readBlendConfig, blendCampaignAsset } from "src/lib/blend/config";
import { createCampaign } from "src/lib/campaigns/create";
import { campaignDepositMemo, recordCampaignDeposit } from "src/lib/campaigns/deposit";
import { scanCampaignDeposits } from "src/lib/campaigns/deposit-scan";
import { createCampaignSchema } from "src/lib/campaigns/schemas";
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

const run = randomUUID().slice(0, 8);
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "OK  " : "FALLA"} ${name}: ${detail}`);
};

async function friendbot(kp: Keypair) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
}

async function submit(kp: Keypair, build: (b: TransactionBuilder) => TransactionBuilder): Promise<string> {
  const account = await horizon.loadAccount(kp.publicKey());
  const tx = build(new TransactionBuilder(account, { fee: "1000", networkPassphrase: blend.networkPassphrase }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  return (await horizon.submitTransaction(tx)).hash;
}

const pay = (from: Keypair, to: string, amount: string, memo: string, asset: Asset = USDC) =>
  submit(from, (b) => b.addOperation(Operation.payment({ destination: to, asset, amount })).addMemo(Memo.text(memo)));

async function main() {
  // Cuentas de testnet.
  const tonki = Keypair.random();
  const merchant = Keypair.random();
  await Promise.all([friendbot(tonki), friendbot(merchant)]);
  await submit(tonki, (b) => b.addOperation(Operation.changeTrust({ asset: USDC })));
  const faucet = await fetch(`${blend.faucetUrl}/getAssets?userId=${merchant.publicKey()}`);
  const faucetTx = new Transaction(xdr.TransactionEnvelope.fromXDR(await faucet.text(), "base64"), blend.networkPassphrase);
  faucetTx.sign(merchant);
  await horizon.submitTransaction(faucetTx);
  console.log(`wallet de campaigns (Tonki): ${tonki.publicKey()}`);
  console.log(`negocio:                     ${merchant.publicKey()}\n`);
  const deps = { wallet: tonki.publicKey() };

  // Negocio, local y dos campaigns en la BD local.
  const today = todayKey(new Date());
  const admin = await prisma.user.create({
    data: { name: `QA fondeo ${run}`, type: "admin", status: "active", wallet_address: merchant.publicKey() },
  });
  const est = await prisma.establishment.create({ data: { admin_id: admin.user_id, name: `Local QA fondeo ${run}` } });

  try {
    const mk = async (key: string) => {
      const r = await createCampaign(
        admin.user_id,
        createCampaignSchema.parse({
          name: `QA fondeo ${key}`,
          establishment_id: est.establishment_id,
          budget_amount: "100",
          start_day: addDays(today, 1),
          end_day: addDays(today, 10),
          max_winners: 10,
          min_qualified_visits: 1,
          idempotency_key: `qa-dep-${key}-${run}`,
        }),
        { checkDestination: async () => "ok" as const }
      );
      if (!r.ok) throw new Error(`createCampaign ${r.status}: ${r.error}`);
      return r.campaign.campaign_id;
    };
    const c1 = await mk("a");
    const c2 = await mk("b");

    // 1. Depósito parcial registrado por hash.
    const h1 = await pay(merchant, tonki.publicKey(), "40", campaignDepositMemo(c1));
    const r1 = await recordCampaignDeposit(admin.user_id, c1, h1, deps);
    const row = await prisma.campaignLedgerEntry.findFirst({ where: { campaign_id: c1, tx_hash: h1 } });
    check(
      "Depósito por hash",
      r1.ok && r1.recorded && r1.deposited === "40.0000000" && r1.missing === "60.0000000" && r1.status === "awaiting_funding",
      r1.ok ? `+${r1.amount}, depositado ${r1.deposited}, falta ${r1.missing}, estado ${r1.status}` : `${r1.status} ${r1.error}`
    );
    check(
      "Ledger con red y hash",
      row?.kind === "deposit" && row.status === "confirmed" && row.network === "testnet" && row.tx_hash === h1 && row.asset_issuer === blend.usdcIssuer,
      `${row?.kind}/${row?.status}, red ${row?.network}, hash ${row?.tx_hash?.slice(0, 12)}…, emisor ${row?.asset_issuer?.slice(0, 8)}…`
    );

    // 2. El mismo hash 10 veces a la vez: una fila.
    const burst = await Promise.all(Array.from({ length: 10 }, () => recordCampaignDeposit(admin.user_id, c1, h1, deps)));
    const rowsH1 = await prisma.campaignLedgerEntry.count({ where: { tx_hash: h1 } });
    check("Mismo hash × 10", rowsH1 === 1 && burst.every((r) => r.ok && !r.recorded), `${rowsH1} fila(s), ${burst.filter((r) => r.ok).length}/10 ok`);

    // 3. Ese hash en otro campaign: rechazado.
    const r3 = await recordCampaignDeposit(admin.user_id, c2, h1, deps);
    check("Hash usado en otro campaign", !r3.ok && r3.status === 409, r3.ok ? "aceptado" : `${r3.status} ${r3.error}`);

    // 4. Memo de otro campaign: no cuenta para este.
    const hWrong = await pay(merchant, tonki.publicKey(), "5", campaignDepositMemo(c2));
    const r4 = await recordCampaignDeposit(admin.user_id, c1, hWrong, deps);
    check("Memo de otro campaign", !r4.ok && r4.status === 402, r4.ok ? "aceptado" : `${r4.status} ${r4.error}`);

    // 5. XLM con el memo correcto: no es el USDC del campaign.
    const hXlm = await pay(merchant, tonki.publicKey(), "10", campaignDepositMemo(c1), Asset.native());
    const r5 = await recordCampaignDeposit(admin.user_id, c1, hXlm, deps);
    check("XLM no cuenta como fondeo", !r5.ok && r5.status === 402, r5.ok ? "aceptado" : `${r5.status} ${r5.error}`);

    // 6. El resto llega sin mandar hash: lo detecta el job, que también encuentra el de c2.
    const h6 = await pay(merchant, tonki.publicKey(), "60", campaignDepositMemo(c1));
    const scan = await scanCampaignDeposits(deps);
    const [camp1, camp2] = await Promise.all([
      prisma.campaign.findUnique({ where: { campaign_id: c1 }, select: { status: true } }),
      prisma.campaignLedgerEntry.findMany({ where: { campaign_id: c2 }, select: { amount: true, tx_hash: true } }),
    ]);
    const rowH6 = await prisma.campaignLedgerEntry.count({ where: { campaign_id: c1, tx_hash: h6 } });
    check(
      "Job detecta depósitos sin hash",
      scan.recorded === 2 && scan.already === 1 && rowH6 === 1 && camp2.length === 1 && camp2[0].tx_hash === hWrong,
      `revisados ${scan.scanned}, con memo ${scan.matched}, nuevos ${scan.recorded}, ya estaban ${scan.already}, fallos ${scan.failed}`
    );
    check("Presupuesto cubierto → active", camp1?.status === "active", `estado ${camp1?.status}`);

    // 7. Correr el job otra vez no duplica nada.
    const again = await scanCampaignDeposits(deps);
    const total = await prisma.campaignLedgerEntry.count({ where: { campaign: { admin_id: admin.user_id } } });
    check("Job repetido", again.recorded === 0 && total === 3, `nuevos ${again.recorded}, filas totales ${total}`);

    // 8. Dinero con el memo de un campaign cancelado: no entra al ledger y el job avisa.
    const c3 = await mk("c");
    await prisma.campaign.update({ where: { campaign_id: c3 }, data: { status: "cancelled" } });
    const h8 = await pay(merchant, tonki.publicKey(), "7", campaignDepositMemo(c3));
    const r8 = await recordCampaignDeposit(admin.user_id, c3, h8, deps);
    const scan8 = await scanCampaignDeposits(deps);
    const rowsC3 = await prisma.campaignLedgerEntry.count({ where: { campaign_id: c3 } });
    check(
      "Campaign cancelado: sin ledger, job avisa",
      !r8.ok && r8.status === 409 && rowsC3 === 0 && scan8.unmatched >= 1,
      `${r8.ok ? "aceptado" : r8.status}, filas ${rowsC3}, sin campaign abierto ${scan8.unmatched}`
    );

    console.log(`\nexplorer: https://stellar.expert/explorer/testnet/account/${tonki.publicKey()}`);
  } finally {
    await prisma.campaignLedgerEntry.deleteMany({ where: { campaign: { admin_id: admin.user_id } } });
    await prisma.adBooking.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.campaign.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.establishment.deleteMany({ where: { admin_id: admin.user_id } });
    await prisma.user.delete({ where: { user_id: admin.user_id } });
    await prisma.$disconnect();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} comprobaciones OK`);
  if (failed) process.exitCode = 1;
}

main().catch(async (e: unknown) => {
  console.error("FALLO:", e instanceof Error ? e.message : e);
  await prisma.$disconnect();
  process.exitCode = 1;
});
