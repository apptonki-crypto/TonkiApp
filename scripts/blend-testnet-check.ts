/**
 * Go/no-go de Blend en testnet (tarjeta #1 del sprint Instaward).
 *
 *   npm run blend:check            # solo lectura: estado del pool, reservas y liquidez
 *   npm run blend:check -- --e2e   # además: cuenta desechable -> faucet -> supply 100 USDC -> withdraw
 *
 * Usa readBlendConfig (defaults de testnet, sustituibles por env). El modo --e2e se niega a
 * correr fuera de testnet. No toca la base de datos ni usa llaves del proyecto.
 */
import {
  Account,
  Address,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

import { blendCampaignAsset, readBlendConfig } from "src/lib/blend/config";

const cfg = readBlendConfig();
const server = new rpc.Server(cfg.rpcUrl);
const horizon = new Horizon.Server(cfg.horizonUrl);
// Cuenta cualquiera: solo sirve de fuente para simular lecturas (no firma ni envía).
const READ_SOURCE = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const POOL_STATUS = ["admin activo", "activo", "admin on-ice", "on-ice", "admin congelado", "congelado", "setup"];
const SCALAR_12 = 1e12;

const addr = (a: string) => nativeToScVal(Address.fromString(a), { type: "address" });
const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));
const fmt = (v: number, decimals: number) =>
  (v / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: 2 });

async function read<T>(contractId: string, method: string, ...args: xdr.ScVal[]): Promise<T> {
  const tx = new TransactionBuilder(new Account(READ_SOURCE, "0"), {
    fee: "100",
    networkPassphrase: cfg.networkPassphrase,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error.split("\n")[0]);
  if (!sim.result) throw new Error(`${method}: simulación sin resultado`);
  return scValToNative(sim.result.retval) as T;
}

type Reserve = {
  config: { enabled: boolean; decimals: number };
  data: { b_rate: bigint; d_rate: bigint; b_supply: bigint; d_supply: bigint; last_time: bigint };
};

async function report(): Promise<boolean> {
  const ledger = await server.getLatestLedger();
  console.log(`Ledger actual: ${ledger.sequence}  RPC: ${cfg.rpcUrl}`);
  console.log(`Pool: ${cfg.poolId}`);

  const poolConfig = await read<{ status: number; oracle: string }>(cfg.poolId, "get_config");
  const statusOk = poolConfig.status <= 1;
  console.log(`  estado: ${poolConfig.status} (${POOL_STATUS[poolConfig.status] ?? "?"})${statusOk ? "" : "  <-- NO admite supply"}`);

  const reserves = await read<string[]>(cfg.poolId, "get_reserve_list");
  let usdcOk = false;
  for (const asset of reserves) {
    const name = await read<string>(asset, "name").catch(() => asset);
    const r = await read<Reserve>(cfg.poolId, "get_reserve", addr(asset));
    const supplied = (Number(r.data.b_supply) * Number(r.data.b_rate)) / SCALAR_12;
    const borrowed = (Number(r.data.d_supply) * Number(r.data.d_rate)) / SCALAR_12;
    const util = supplied > 0 ? (borrowed / supplied) * 100 : 0;
    console.log(
      `  ${name.padEnd(64)} supply ${fmt(supplied, r.config.decimals).padStart(16)}  ` +
        `disponible ${fmt(supplied - borrowed, r.config.decimals).padStart(14)}  uso ${util.toFixed(1)}%` +
        (r.config.enabled ? "" : "  (deshabilitada)"),
    );
    if (asset === cfg.usdcContractId) usdcOk = r.config.enabled && supplied - borrowed > 0;
  }

  const usdcName = await read<string>(cfg.usdcContractId, "name");
  const issuerOk = usdcName === `USDC:${cfg.usdcIssuer}`;
  console.log(`USDC del pool: ${usdcName}${issuerOk ? "" : "  <-- no coincide con BLEND_USDC_ISSUER"}`);
  console.log(`CAMPAIGN_ASSET para testnet: ${blendCampaignAsset(cfg)}`);

  const go = statusOk && usdcOk && issuerOk;
  console.log(`\nResultado: ${go ? "GO" : "NO-GO"}`);
  return go;
}

async function waitSoroban(hash: string): Promise<void> {
  for (let i = 0; i < 30; i++) {
    const r = await server.getTransaction(hash);
    if (r.status === rpc.Api.GetTransactionStatus.SUCCESS) return;
    if (r.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`tx FAILED ${hash}`);
    await new Promise((s) => setTimeout(s, 2000));
  }
  throw new Error(`timeout esperando ${hash}`);
}

/** request_type de Blend: 0 = Supply, 1 = Withdraw (sin colateral). */
async function poolSubmit(kp: Keypair, requestType: 0 | 1, amount: bigint): Promise<string> {
  const me = addr(kp.publicKey());
  const request = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("address"), val: addr(cfg.usdcContractId) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("amount"), val: nativeToScVal(amount, { type: "i128" }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("request_type"), val: nativeToScVal(requestType, { type: "u32" }) }),
  ]);
  const account = await server.getAccount(kp.publicKey());
  let tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: cfg.networkPassphrase })
    .addOperation(new Contract(cfg.poolId).call("submit", me, me, me, xdr.ScVal.scvVec([request])))
    .setTimeout(60)
    .build();
  tx = await server.prepareTransaction(tx);
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`sendTransaction ERROR ${json(sent.errorResult)}`);
  await waitSoroban(sent.hash);
  return sent.hash;
}

async function usdcBalance(publicKey: string): Promise<string> {
  const a = await horizon.loadAccount(publicKey);
  const b = a.balances.find(
    (x) => "asset_code" in x && x.asset_code === "USDC" && x.asset_issuer === cfg.usdcIssuer,
  );
  return b ? b.balance : "sin trustline";
}

async function e2e(): Promise<void> {
  if (cfg.networkPassphrase !== Networks.TESTNET) throw new Error("--e2e solo corre en testnet");
  if (!cfg.faucetUrl) throw new Error("--e2e necesita BLEND_FAUCET_URL");
  const kp = Keypair.random();
  console.log(`\nE2E con cuenta desechable ${kp.publicKey()}`);

  const fb = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!fb.ok) throw new Error(`friendbot HTTP ${fb.status}`);
  console.log("  1. friendbot: cuenta fondeada con XLM");

  const resp = await fetch(`${cfg.faucetUrl}/getAssets?userId=${kp.publicKey()}`);
  if (!resp.ok) throw new Error(`faucet HTTP ${resp.status}`);
  const faucetTx = new Transaction(xdr.TransactionEnvelope.fromXDR(await resp.text(), "base64"), cfg.networkPassphrase);
  faucetTx.sign(kp);
  const f = await horizon.submitTransaction(faucetTx);
  console.log(`  2. faucet Blend: ${await usdcBalance(kp.publicKey())} USDC  (tx ${f.hash})`);

  const supply = await poolSubmit(kp, 0, BigInt(100 * 10_000_000));
  console.log(`  3. supply 100 USDC: saldo ${await usdcBalance(kp.publicKey())}  (tx ${supply})`);

  // Pedir de más retira toda la posición: el pool devuelve solo lo que hay.
  const withdraw = await poolSubmit(kp, 1, BigInt(1_000 * 10_000_000));
  console.log(`  4. withdraw total: saldo ${await usdcBalance(kp.publicKey())}  (tx ${withdraw})`);
  console.log(`  explorer: https://stellar.expert/explorer/testnet/account/${kp.publicKey()}`);
}

async function main() {
  const go = await report();
  if (process.argv.includes("--e2e")) await e2e();
  if (!go) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error("FALLO:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
