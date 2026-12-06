import { fetchSessionJson } from "src/lib/api/fetchSessionJson";
import type { PaymentIntent } from "src/lib/charges/types";
import type { AssetFunds } from "src/lib/wallet/funds";

export type MembershipInfo = {
  active: boolean;
  expires_at: string | null;
  price_mxn: number;
  days: number;
  /** Códigos de los activos con los que se puede pagar; el primero es el predeterminado. */
  pay_assets?: string[];
  /** Costo de la membresía en cada activo contra el saldo de la wallet del admin. */
  funds?: AssetFunds[];
  /** Vigente, por vencer y sin saldo para renovar en ningún activo. */
  renewal_funds_alert?: boolean;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function fetchMembershipClient() {
  return fetchSessionJson<MembershipInfo>("/api/admin/membership", {
    networkErrorMessage: "Sin conexión. No pudimos cargar tu membresía.",
    parse: (body) => {
      const m = isObject(body) ? body.membership : null;
      return isObject(m) && typeof m.active === "boolean" ? (m as MembershipInfo) : null;
    },
  });
}

export function lockMembershipIntentClient(asset?: string | null) {
  return fetchSessionJson<PaymentIntent>("/api/admin/membership/intent", {
    method: "POST",
    ...(asset
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ asset }) }
      : {}),
    networkErrorMessage: "Sin conexión. No pudimos preparar el pago.",
    parse: (body) => {
      const i = isObject(body) ? body.intent : null;
      return isObject(i) && typeof i.amount === "string" ? (i as unknown as PaymentIntent) : null;
    },
  });
}
