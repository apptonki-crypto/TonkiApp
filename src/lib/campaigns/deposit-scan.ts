import { timingSafeEqual } from "node:crypto";

import prisma from "src/lib/db";
import { apiError, apiSuccess } from "src/lib/api/response";
import { readHorizonUrl } from "src/lib/charges/settlement/config";
import {
  CAMPAIGN_DEPOSITABLE,
  CAMPAIGN_DEPOSIT_MEMO_PREFIX,
  campaignDepositMemo,
  readCampaignDepositWallet,
  recordCampaignDeposit,
} from "src/lib/campaigns/deposit";

/** Cuántos pagos recientes de la wallet revisa cada corrida (el máximo de una página de Horizon). */
export const DEPOSIT_SCAN_LIMIT = 200;

type HorizonPayment = {
  type?: string;
  to?: string;
  asset_type?: string;
  transaction_hash?: string;
  transaction?: { memo_type?: string; memo?: string; successful?: boolean };
};

export type DepositScanResult = {
  scanned: number;
  matched: number;
  /** Pagos con memo `cmp-` que no son de ningún campaign que acepte fondeo: revisar a mano. */
  unmatched: number;
  recorded: number;
  already: number;
  failed: number;
};

type ScanDeps = {
  wallet?: string | null;
  horizonUrl?: string;
  fetchImpl?: typeof fetch;
  record?: typeof recordCampaignDeposit;
  listCampaignIds?: () => Promise<string[]>;
};

async function listDepositableCampaignIds(): Promise<string[]> {
  const rows = await prisma.campaign.findMany({
    where: { status: { in: [...CAMPAIGN_DEPOSITABLE] } },
    select: { campaign_id: true },
  });
  return rows.map((r) => r.campaign_id);
}

/**
 * Detecta depósitos sin que el negocio mande el hash: lee los últimos pagos que recibió la
 * wallet de campaigns y registra los que traen el memo de un campaign que acepta fondeo.
 * Repetir es seguro (cada transacción cuenta una vez). Revisa solo la página más reciente:
 * si entre dos corridas llegan más de `DEPOSIT_SCAN_LIMIT` pagos, los más viejos quedan para
 * el `POST .../deposits` con el hash.
 */
export async function scanCampaignDeposits(deps: ScanDeps = {}): Promise<DepositScanResult> {
  const wallet = deps.wallet === undefined ? readCampaignDepositWallet() : deps.wallet;
  if (!wallet) throw new Error("CAMPAIGN_WALLET_ADDRESS no configurada");
  const horizon = deps.horizonUrl ?? readHorizonUrl();
  const fetchImpl = deps.fetchImpl ?? fetch;

  const res = await fetchImpl(
    `${horizon}/accounts/${encodeURIComponent(wallet)}/payments?order=desc&limit=${DEPOSIT_SCAN_LIMIT}&join=transactions`,
    { headers: { accept: "application/json" }, cache: "no-store" }
  );
  if (res.status === 404) return { scanned: 0, matched: 0, unmatched: 0, recorded: 0, already: 0, failed: 0 };
  if (!res.ok) throw new Error(`Horizon respondió ${res.status}`);
  const body = (await res.json()) as { _embedded?: { records?: HorizonPayment[] } };
  const payments = body._embedded?.records ?? [];

  const ids = await (deps.listCampaignIds ?? listDepositableCampaignIds)();
  const byMemo = new Map(ids.map((id) => [campaignDepositMemo(id), id]));

  // Una transacción puede traer varios pagos: se registra una vez.
  const candidates = new Map<string, string>();
  const unmatched = new Set<string>();
  for (const p of payments) {
    if (p.type !== "payment" || p.to !== wallet || p.asset_type === "native") continue;
    if (p.transaction?.successful === false || p.transaction?.memo_type !== "text") continue;
    const memo = p.transaction.memo ?? "";
    if (!memo.startsWith(CAMPAIGN_DEPOSIT_MEMO_PREFIX) || !p.transaction_hash) continue;
    const campaignId = byMemo.get(memo);
    if (campaignId) candidates.set(p.transaction_hash, campaignId);
    else unmatched.add(p.transaction_hash);
  }

  for (const hash of unmatched) {
    // El dinero llegó, pero el memo no es de un campaign abierto (cerrado, cancelado o desconocido).
    console.warn(`[campaigns-deposits] ${hash}: memo de campaign que no acepta fondeo; revisar y devolver`);
  }
  const result: DepositScanResult = {
    scanned: payments.length,
    matched: candidates.size,
    unmatched: unmatched.size,
    recorded: 0,
    already: 0,
    failed: 0,
  };
  const record = deps.record ?? recordCampaignDeposit;
  for (const [hash, campaignId] of candidates) {
    try {
      // Misma wallet que se revisó: el registro no debe volver a leerla de env.
      const r = await record(null, campaignId, hash, { wallet });
      if (r.ok && r.recorded) result.recorded += 1;
      else if (r.ok) result.already += 1;
      else {
        result.failed += 1;
        console.error(`[campaigns-deposits] ${hash} → ${campaignId}: ${r.error}`);
      }
    } catch (error) {
      result.failed += 1;
      console.error(`[campaigns-deposits] falló ${hash} → ${campaignId}`, error);
    }
  }
  return result;
}

function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Punto de entrada del scheduler. Solo responde a `CRON_SECRET`; si falta, queda cerrado. */
export async function handleDepositScanCron(request: Request, deps: ScanDeps = {}): Promise<Response> {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (!secret) return apiError("Cron no configurado.", 503);
  const header = request.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!provided || !secretMatches(provided, secret)) return apiError("No autorizado.", 401);

  const wallet = deps.wallet === undefined ? readCampaignDepositWallet() : deps.wallet;
  if (!wallet) return apiError("El fondeo de campaigns no está configurado.", 503);
  try {
    return apiSuccess(await scanCampaignDeposits({ ...deps, wallet }));
  } catch (error) {
    console.error("[campaigns-deposits] no se pudo revisar la wallet", error);
    return apiError("No se pudo revisar la wallet de campaigns.", 502);
  }
}
