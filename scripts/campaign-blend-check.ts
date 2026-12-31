/**
 * Prueba de supply y withdraw de Blend (tarjetas #4 y #5) contra MySQL **local** y la **testnet** real.
 *
 *   npm run campaigns:blend-check
 *
 * Crea una wallet de campaigns desechable (con trustline al USDC de Blend) y un negocio fondeado
 * con el faucet. Fondea dos campaigns, hace supply real al pool TestnetV2, simula una caída tras
 * enviar, adelanta el fin de los campaigns y retira cada uno por separado (la wallet es compartida),
 * comprobando el ledger, la conciliación, la idempotencia y que un retiro no toque la parte del
 * otro. Borra sus filas al terminar. Se niega a correr si DATABASE_URL no apunta a localhost.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { Asset, Horizon, Keypair, Memo, Networks, Operation, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";

import { addDays, todayKey } from "src/lib/ads/days";
import { blendCampaignAsset, readBlendConfig } from "src/lib/blend/config";
import { createBlendPoolClient } from "src/lib/blend/pool";
import {
  runCampaignBlendJob,
  settlePendingBlendEntry,
  supplyCampaignToBlend,
  withdrawCampaignFromBlend,
  type BlendDeps,
} from "src/lib/campaigns/blend";
import { createCampaign } from "src/lib/campaigns/create";
import { campaignDepositMemo, recordCampaignDeposit } from "src/lib/campaigns/deposit";
import { listCampaignsToReconcile } from "src/lib/campaigns/reconcile";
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

async function usdcBalance(address: string): Promise<number> {
  const acc = await horizon.loadAccount(address);
  const line = acc.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && "asset_issuer" in b && b.asset_issuer === blend.usdcIssuer);
  return line ? Number(line.balance) : 0;
}

const campaignState = (id: string) =>
  prisma.campaign.findUniqueOrThrow({
    where: { campaign_id: id },
    select: { status: true, blend_pool_id: true, blend_position_id: true, blend_b_tokens: true },
  });
const rows = (id: string, kind: string) =>
  prisma.campaignLedgerEntry.findMany({ where: { campaign_id: id, kind }, select: { amount: true, status: true, tx_hash: true } });

async function main() {
  const tonki = Keypair.random();
  const merchant = Keypair.random();
  await Promise.all([friendbot(tonki), friendbot(merchant)]);
  await submit(tonki, (b) => b.addOperation(Operation.changeTrust({ asset: USDC })));
  let faucetXdr = "";
  for (let i = 0; i < 3 && !faucetXdr; i++) {
    const body = await (await fetch(`${blend.faucetUrl}/getAssets?userId=${merchant.publicKey()}`)).text();
    if (/^AAAA/.test(body.trim())) faucetXdr = body.trim();
    else await new Promise((r) => setTimeout(r, 3000));
  }
  if (!faucetXdr) throw new Error("El faucet de Blend no respondió con una transacción");
  const faucetTx = new Transaction(xdr.TransactionEnvelope.fromXDR(faucetXdr, "base64"), blend.networkPassphrase);
  faucetTx.sign(merchant);
  await horizon.submitTransaction(faucetTx);
  console.log(`wallet de campaigns (Tonki): ${tonki.publicKey()}`);
  console.log(`negocio:                     ${merchant.publicKey()}\n`);

  const client = createBlendPoolClient(blend, tonki);
  const deps: BlendDeps = { client, config: blend };
  const today = todayKey(new Date());

  const admin = await prisma.user.create({
    data: { name: `QA blend ${run}`, type: "admin", status: "active", wallet_address: merchant.publicKey() },
  });
  const est = await prisma.establishment.create({ data: { admin_id: admin.user_id, name: `Local QA blend ${run}` } });

  try {
    const fund = async (key: string, budget: string) => {
      const r = await createCampaign(
        admin.user_id,
        createCampaignSchema.parse({
          name: `QA blend ${key}`,
          establishment_id: est.establishment_id,
          budget_amount: budget,
          start_day: addDays(today, 1),
          end_day: addDays(today, 10),
          max_winners: 10,
          min_qualified_visits: 1,
          idempotency_key: `qa-blend-${key}-${run}`,
        }),
        { checkDestination: async () => "ok" as const }
      );
      if (!r.ok) throw new Error(`createCampaign ${r.status}: ${r.error}`);
      const id = r.campaign.campaign_id;
      const hash = await submit(merchant, (b) =>
        b.addOperation(Operation.payment({ destination: tonki.publicKey(), asset: USDC, amount: budget })).addMemo(Memo.text(campaignDepositMemo(id)))
      );
      const dep = await recordCampaignDeposit(admin.user_id, id, hash, { wallet: tonki.publicKey() });
      if (!dep.ok || dep.status !== "active") throw new Error(`depósito de ${key}: ${JSON.stringify(dep)}`);
      return id;
    };
    const c1 = await fund("a", "100");
    const c2 = await fund("b", "50");
    const walletStart = await usdcBalance(tonki.publicKey());

    // 1. Supply de c1, dos corridas a la vez: una sola transacción y una sola fila.
    const [s1, s1b] = await Promise.all([supplyCampaignToBlend(c1, deps), supplyCampaignToBlend(c1, deps)]);
    const sup1 = await rows(c1, "supply");
    const st1 = await campaignState(c1);
    const supplied = [s1, s1b].filter((r) => r.ok && r.action === "supplied");
    check(
      "Supply × 2 a la vez",
      supplied.length === 1 && sup1.length === 1 && sup1[0].status === "confirmed" && sup1[0].amount.toFixed(7) === "-100.0000000",
      `${supplied.length} supply, ${sup1.length} fila(s): ${sup1.map((r) => `${r.amount.toFixed(7)} ${r.status}`).join(", ")}`
    );
    check(
      "Posición guardada",
      st1.blend_pool_id === blend.poolId && st1.blend_position_id === tonki.publicKey() && !!st1.blend_b_tokens?.gt(0),
      `pool ${st1.blend_pool_id?.slice(0, 8)}…, dueño ${st1.blend_position_id?.slice(0, 8)}…, bTokens ${st1.blend_b_tokens?.toFixed(7)}`
    );
    const afterSupply = await usdcBalance(tonki.publicKey());
    check("El USDC salió de la wallet", Math.abs(walletStart - afterSupply - 100) < 1e-6, `${walletStart} → ${afterSupply}`);

    const again = await supplyCampaignToBlend(c1, deps);
    check("Supply repetido no hace nada", again.ok && again.action === "skipped", JSON.stringify(again));

    // 2. Supply de c2 que "se cae" tras enviar: queda pendiente y el job lo termina sin reenviar.
    const crashing: BlendDeps = { ...deps, client: { ...client, outcome: async () => ({ status: "not_found" }) }, waitAttempts: 1, sleep: async () => {} };
    const s2 = await supplyCampaignToBlend(c2, crashing);
    await new Promise((r) => setTimeout(r, 8000));
    const job1 = await runCampaignBlendJob(deps);
    const sup2 = await rows(c2, "supply");
    const st2 = await campaignState(c2);
    check(
      "Caída tras enviar → el job lo termina",
      s2.ok && s2.action === "pending" && job1.pending.confirmed === 1 && sup2.length === 1 && sup2[0].status === "confirmed" && !!st2.blend_b_tokens?.gt(0),
      `primero ${s2.ok ? s2.action : s2.error}; job ${JSON.stringify(job1)}; bTokens c2 ${st2.blend_b_tokens?.toFixed(7)}`
    );

    // 3. Antes de terminar no se retira; al terminar no se concilia sin el withdraw.
    const early = await withdrawCampaignFromBlend(c1, deps);
    check("Withdraw antes del fin no hace nada", early.ok && early.action === "skipped", JSON.stringify(early));
    await prisma.campaign.update({ where: { campaign_id: c1 }, data: { start_day: addDays(today, -5), end_day: addDays(today, -1) } });
    const toReconcile = await listCampaignsToReconcile();
    check("Sin withdraw no entra a conciliación", !toReconcile.includes(c1), `${toReconcile.length} en la lista`);

    // 4. Withdraw de c1, dos a la vez: uno solo, monto real al ledger, rendimiento y conciliación.
    const before = await usdcBalance(tonki.publicKey());
    const [w1, w1b] = await Promise.all([withdrawCampaignFromBlend(c1, deps), withdrawCampaignFromBlend(c1, deps)]);
    const wd1 = await rows(c1, "withdraw");
    const y1 = await rows(c1, "realized_yield");
    const after = await usdcBalance(tonki.publicKey());
    const got = wd1[0]?.amount.toNumber() ?? 0;
    check(
      "Withdraw × 2 a la vez",
      [w1, w1b].filter((r) => r.ok && r.action === "withdrawn").length === 1 && wd1.length === 1 && wd1[0].status === "confirmed",
      `${wd1.length} fila(s): ${wd1.map((r) => `+${r.amount.toFixed(7)} ${r.status}`).join(", ")}`
    );
    check("Monto real = lo que llegó a la wallet", Math.abs(after - before - got) < 1e-6 && got >= 100 - 1e-6, `recibido ${got}, wallet ${before} → ${after}`);
    check(
      "Rendimiento realizado",
      y1.length === 1 && y1[0].amount.toFixed(7) === wd1[0].amount.sub(100).toFixed(7),
      `${y1.map((r) => r.amount.toFixed(7)).join(", ")}`
    );
    const st1b = await campaignState(c1);
    const rec1 = await prisma.campaignReconciliation.findUnique({ where: { campaign_id: c1 } });
    check(
      "Conciliado tras el withdraw",
      st1b.status === "reconciled" && rec1?.status === "ok" && rec1.shortfall.isZero(),
      `estado ${st1b.status}, conciliación ${rec1?.status}, faltante ${rec1?.shortfall.toFixed(7)}, bTokens que quedan ${st1b.blend_b_tokens?.toFixed(7)}`
    );
    const st2b = await campaignState(c2);
    check("No tocó la parte de c2", st2b.blend_b_tokens?.equals(st2.blend_b_tokens ?? -1) === true, `bTokens c2 ${st2b.blend_b_tokens?.toFixed(7)}`);

    // 5. El job retira c2 al terminar y lo concilia.
    await prisma.campaign.update({ where: { campaign_id: c2 }, data: { start_day: addDays(today, -5), end_day: addDays(today, -1) } });
    const job2 = await runCampaignBlendJob(deps);
    const st2c = await campaignState(c2);
    const wd2 = await rows(c2, "withdraw");
    check(
      "Job: withdraw + conciliación de c2",
      job2.withdrawn === 1 && st2c.status === "reconciled" && wd2[0]?.amount.toNumber() >= 50 - 1e-6,
      `job ${JSON.stringify(job2)}; estado ${st2c.status}; recibido ${wd2[0]?.amount.toFixed(7)}`
    );
    const job3 = await runCampaignBlendJob(deps);
    check("Job repetido no hace nada", job3.supplied === 0 && job3.withdrawn === 0 && job3.errors === 0, JSON.stringify(job3));

    // 6. Pendiente vieja cuyo hash nunca llegó a la red: se marca failed.
    const ghost = await prisma.campaignLedgerEntry.create({
      data: {
        campaign_id: c2,
        kind: "supply",
        amount: -1,
        asset_code: "USDC",
        asset_issuer: blend.usdcIssuer,
        network: "testnet",
        tx_hash: randomBytes(32).toString("hex"),
        status: "pending",
        idempotency_key: `supply:qa-ghost-${run}`,
        created_at: new Date(Date.now() - 10 * 60_000),
      },
      select: { entry_id: true, campaign_id: true, kind: true, tx_hash: true, created_at: true },
    });
    const g = await settlePendingBlendEntry(ghost, deps);
    check("Pendiente perdida → failed", g === "failed", g);

    console.log(`\nexplorer: https://stellar.expert/explorer/testnet/account/${tonki.publicKey()}`);
  } finally {
    const mine = { campaign: { admin_id: admin.user_id } };
    await prisma.campaignReconciliation.deleteMany({ where: mine });
    await prisma.campaignLedgerEntry.deleteMany({ where: mine });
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
  console.error("FALLO:", e instanceof Error ? e.stack ?? e.message : e);
  await prisma.$disconnect();
  process.exitCode = 1;
});
