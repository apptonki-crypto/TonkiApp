/**
 * Cliente mínimo del lending pool de Blend para la wallet de campaigns (tarjetas #4 y #5).
 *
 * Solo dos operaciones de `pool.submit`: Supply (request_type 0) y Withdraw (1), sin colateral.
 * El resultado sale del evento del pool, no de cálculos propios:
 *   ["supply",   asset, from] → [tokens_in,  b_tokens_minted]
 *   ["withdraw", asset, from] → [tokens_out, b_tokens_burnt]
 * (verificado en testnet el 2026-12-29).
 */
import {
  Account,
  Address,
  Contract,
  Keypair,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

import type { BlendConfig } from "src/lib/blend/config";

export type PoolOp = "supply" | "withdraw";
const REQUEST_TYPE: Record<PoolOp, number> = { supply: 0, withdraw: 1 };
/** b_rate y d_rate de Blend v2 vienen escalados a 12 decimales. */
export const B_RATE_SCALAR = BigInt(1_000_000_000_000);
/** Validez de la transacción: pasado esto ya no puede entrar a un ledger. */
export const SUBMIT_TIMEOUT_SECONDS = 60;

export type PoolEvent = { tokens: bigint; bTokens: bigint };

export type SubmitOutcome =
  | { status: "success"; event: PoolEvent | null }
  | { status: "failed" }
  | { status: "not_found" };

export interface BlendPoolClient {
  /** Wallet que firma y dueña de la posición. */
  readonly wallet: string;
  /** b_rate actual de la reserva USDC (escala 1e12). */
  readBRate(): Promise<bigint>;
  /** Arma, simula y firma `submit`. No envía: el hash se conoce antes de enviar. */
  buildSubmit(op: PoolOp, amount: bigint): Promise<{ hash: string; envelope: string }>;
  /** Envía un sobre firmado. `rejected` = la red no lo aceptó y no va a entrar. */
  send(envelope: string): Promise<"sent" | "rejected">;
  /** Estado de una transacción en el RPC, con el evento del pool si salió bien. */
  outcome(hash: string, op: PoolOp): Promise<SubmitOutcome>;
  /** ¿Horizon conoce la transacción? Se usa cuando el RPC ya no la tiene. */
  existsOnHorizon(hash: string): Promise<boolean>;
}

const addr = (a: string) => nativeToScVal(Address.fromString(a), { type: "address" });

function poolEventFrom(
  events: xdr.ContractEvent[],
  cfg: BlendConfig,
  op: PoolOp,
  wallet: string
): PoolEvent | null {
  for (const ev of events) {
    const id = ev.contractId();
    if (!id || StrKey.encodeContract(Buffer.from(id as unknown as Uint8Array)) !== cfg.poolId) continue;
    const body = ev.body().v0();
    const topics = body.topics().map((t) => scValToNative(t) as unknown);
    if (topics[0] !== op || topics[1] !== cfg.usdcContractId || topics[2] !== wallet) continue;
    const data = scValToNative(body.data()) as unknown;
    if (!Array.isArray(data) || data.length < 2) continue;
    return { tokens: BigInt(data[0] as bigint), bTokens: BigInt(data[1] as bigint) };
  }
  return null;
}

/** Margen sobre lo simulado: el RPC puede simular sobre un ledger anterior (p. ej. justo tras un supply). */
export const RESOURCE_MARGIN = 1.25;
/** Tope de instrucciones por transacción de la red. */
const MAX_TX_INSTRUCTIONS = 100_000_000;

/**
 * Como `prepareTransaction`, pero con margen en instrucciones, bytes y comisión de recursos.
 * Sin margen, una simulación sobre un estado un ledger atrasado puede quedarse corta y la
 * transacción falla en la red con `ResourceLimitExceeded` (visto en testnet el 2026-12-29).
 */
async function withResourceMargin(server: rpc.Server, tx: ReturnType<TransactionBuilder["build"]>) {
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`Simulación de Blend falló: ${sim.error}`);
  const data = sim.transactionData.build();
  const res = data.resources();
  const up = (n: number) => Math.ceil(n * RESOURCE_MARGIN);
  const margined = new SorobanDataBuilder(data)
    .setResources(Math.min(up(res.instructions()), MAX_TX_INSTRUCTIONS), up(res.diskReadBytes()), up(res.writeBytes()))
    .setResourceFee(BigInt(Math.ceil(Number(data.resourceFee().toBigInt()) * RESOURCE_MARGIN)))
    .build();
  // `build()` suma al fee la comisión de recursos del sorobanData: con el margen ya incluida.
  return rpc.assembleTransaction(tx, sim).setSorobanData(margined).build();
}

export function createBlendPoolClient(cfg: BlendConfig, signer: Keypair): BlendPoolClient {
  const server = new rpc.Server(cfg.rpcUrl);
  const wallet = signer.publicKey();

  return {
    wallet,

    async readBRate() {
      const tx = new TransactionBuilder(new Account(wallet, "0"), { fee: "100", networkPassphrase: cfg.networkPassphrase })
        .addOperation(new Contract(cfg.poolId).call("get_reserve", addr(cfg.usdcContractId)))
        .setTimeout(30)
        .build();
      const sim = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim) || !sim.result) throw new Error("get_reserve: simulación falló");
      const reserve = scValToNative(sim.result.retval) as { data: { b_rate: bigint } };
      return BigInt(reserve.data.b_rate);
    },

    async buildSubmit(op, amount) {
      const request = xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("address"), val: addr(cfg.usdcContractId) }),
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("amount"), val: nativeToScVal(amount, { type: "i128" }) }),
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("request_type"), val: nativeToScVal(REQUEST_TYPE[op], { type: "u32" }) }),
      ]);
      const account = await server.getAccount(wallet);
      const me = addr(wallet);
      let tx = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: cfg.networkPassphrase })
        .addOperation(new Contract(cfg.poolId).call("submit", me, me, me, xdr.ScVal.scvVec([request])))
        .setTimeout(SUBMIT_TIMEOUT_SECONDS)
        .build();
      tx = await withResourceMargin(server, tx);
      tx.sign(signer);
      return { hash: tx.hash().toString("hex"), envelope: tx.toXDR() };
    },

    async send(envelope) {
      const tx = TransactionBuilder.fromXDR(envelope, cfg.networkPassphrase);
      const sent = await server.sendTransaction(tx);
      return sent.status === "ERROR" ? "rejected" : "sent";
    },

    async outcome(hash, op) {
      const r = await server.getTransaction(hash);
      if (r.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return { status: "not_found" };
      if (r.status === rpc.Api.GetTransactionStatus.FAILED) return { status: "failed" };
      const events = (r.events?.contractEventsXdr ?? []).flat();
      return { status: "success", event: poolEventFrom(events, cfg, op, wallet) };
    },

    async existsOnHorizon(hash) {
      const res = await fetch(`${cfg.horizonUrl}/transactions/${encodeURIComponent(hash)}`, {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      if (res.status === 404) return false;
      if (!res.ok) throw new Error(`Horizon respondió ${res.status}`);
      return true;
    },
  };
}
