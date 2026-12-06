import { fetchSessionJson } from "src/lib/api/fetchSessionJson";
import type { AirdropAssetCode } from "src/lib/airdrop/constants";

export type PrepareAirdropSuccess = {
  unsigned_xdr: string;
  network_passphrase: string;
  source_public_key: string;
  total_amount: number;
  users_involved: number;
  asset: AirdropAssetCode;
  fees: {
    user_pool: number;
    app_fee: number;
    stellar_reserve: number;
    app_fee_destination: string;
  };
};

export type SendAirdropSuccess = {
  message: string;
  log_id: string;
  transaction_hash: string;
  horizon_url: string;
  source_public_key: string;
  total_amount: number;
  users_involved: number;
  asset: AirdropAssetCode;
  fees: {
    user_pool: number;
    app_fee: number;
    stellar_reserve: number;
    app_fee_destination: string;
  };
};

export type PrepareAirdropResult =
  | { ok: true; data: PrepareAirdropSuccess }
  | { ok: false; error: string; unauthorized?: true };

export type SendAirdropResult =
  | { ok: true; data: SendAirdropSuccess }
  | { ok: false; error: string; unauthorized?: true };

export async function prepareAdminAirdrop(): Promise<PrepareAirdropResult> {
  return fetchSessionJson("/api/admin/airdrop/prepare", {
    networkErrorMessage: "No se pudo preparar el airdrop",
    method: "POST",
    invalidFormatMessage: "Formato de preparación inesperado",
    parse: (body) => {
      const data = body as Partial<PrepareAirdropSuccess>;
      if (!data.unsigned_xdr || !data.network_passphrase) return null;
      return {
        unsigned_xdr: data.unsigned_xdr,
        network_passphrase: data.network_passphrase,
        source_public_key: data.source_public_key as string,
        total_amount: data.total_amount as number,
        users_involved: data.users_involved as number,
        fees: data.fees as PrepareAirdropSuccess["fees"],
        asset: data.asset as AirdropAssetCode,
      };
    },
  });
}

export type ConfirmAirdropResult =
  | { ok: true; data: SendAirdropSuccess }
  | { ok: false; error: string; unauthorized?: true };

/** Registra en el servidor el hash que Pollar ya envió. Reintenta mientras Horizon lo indexa. */
export async function confirmAdminAirdrop(
  txHash: string
): Promise<ConfirmAirdropResult> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await fetch("/api/admin/airdrop/send", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tx_hash: txHash }),
    }).catch(() => null);
    if (!response) return { ok: false, error: "No se pudo contactar al servidor" };
    const body = (await response.json().catch(() => null)) as
      | (Partial<SendAirdropSuccess> & { success?: boolean; retry?: boolean; error?: string })
      | null;
    if (response.status === 401 || response.status === 403) {
      return { ok: false, error: body?.error ?? "Sesión no válida", unauthorized: true };
    }
    if (response.status === 202 && body?.retry) {
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }
    if (!response.ok || !body?.success || !body.transaction_hash || !body.horizon_url) {
      return { ok: false, error: body?.error ?? "No se pudo registrar el airdrop" };
    }
    return {
      ok: true,
      data: {
        message: body.message ?? "Airdrop enviado con éxito",
        log_id: body.log_id as string,
        transaction_hash: body.transaction_hash,
        horizon_url: body.horizon_url,
        source_public_key: body.source_public_key as string,
        total_amount: body.total_amount as number,
        users_involved: body.users_involved as number,
        fees: body.fees as SendAirdropSuccess["fees"],
        asset: body.asset as AirdropAssetCode,
      },
    };
  }
  return {
    ok: false,
    error: "La transacción se envió pero la red aún no la confirma. Revisa el historial en unos minutos.",
  };
}
