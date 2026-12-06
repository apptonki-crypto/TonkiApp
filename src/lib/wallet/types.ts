import type { PollarNetwork } from "src/lib/auth/pollarPublicConfig";

/** Montos en string decimal de Stellar (hasta 7 decimales); pesos con 2. */
export type WalletBalance = {
  asset_code: string;
  /** null para XLM nativo. */
  asset_issuer: string | null;
  amount: string;
  /** Valor aproximado en pesos; null si no hay tipo de cambio para el activo. */
  mxn_value: string | null;
};

export type WalletSummary = {
  address: string | null;
  network: PollarNetwork;
  /** Una cuenta Stellar no existe hasta recibir su primer XLM. */
  funded: boolean;
  balances: WalletBalance[];
  /** Suma de los saldos con tipo de cambio conocido. */
  total_mxn: string | null;
  explorer_url: string;
};

export type WalletMovementType =
  | "payment"
  | "path_payment"
  | "create_account";

export type WalletMovement = {
  id: string;
  type: WalletMovementType;
  direction: "in" | "out";
  amount: string;
  asset_code: string;
  /** La otra cuenta; null si fue un movimiento entre la misma wallet. */
  counterparty: string | null;
  created_at: string;
  tx_hash: string;
  memo: string | null;
  /** El memo es de un cobro de Tonki (`tonki-…`). */
  tonki_charge: boolean;
};

export type WalletMovementsPage = {
  movements: WalletMovement[];
  next_cursor: string | null;
  explorer_url: string;
};
