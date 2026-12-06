/** Resultado de `sendPayment` de Pollar que no fue éxito ni pendiente. */
export type SendPaymentFailure = {
  status: "cosign_pending" | "error" | (string & {});
  details?: string | null;
  code?: string | null;
  message?: string | null;
};

const INSUFFICIENT = /underfunded|insufficient|no.?balance|not enough|saldo|fondos|low.?reserve/i;
const NO_TRUSTLINE = /no.?trust|trustline/i;
const REJECTED = /reject|denied|cancel|declin|rechaz|cancel/i;
const RECOVERY = /recovery.?required|wallet_recovery/i;
const CONFLICT = /conflict|in.?progress|in.?flight|pending|replay|jti|bad_?seq|sequence|duplicate|409/i;
const NO_DESTINATION = /no.?destination|destination.*(not|does)|op_no_destination/i;

/** Pollar bloquea la firma hasta que la wallet tenga un método de recuperación. */
export function isRecoveryRequired(outcome: SendPaymentFailure): boolean {
  return RECOVERY.test(`${outcome.details ?? ""} ${outcome.code ?? ""} ${outcome.message ?? ""}`);
}

/**
 * Mensaje en español para un pago que no salió de la wallet del cliente.
 * Cubre fondos insuficientes, wallet sin la línea de confianza del activo, rechazo del
 * cliente y la aprobación pendiente en otro dispositivo.
 */
export function describeSendPaymentFailure(outcome: SendPaymentFailure): string {
  if (outcome.status === "cosign_pending") {
    return "Aprueba la transferencia en tu dispositivo y vuelve a intentar.";
  }
  const details = outcome.status === "error" ? (outcome.details ?? "") : "";
  const raw = `${details} ${outcome.code ?? ""} ${outcome.message ?? ""}`;
  if (isRecoveryRequired(outcome)) {
    return "Antes de pagar, configura la recuperación de tu wallet (passkey, otro dispositivo o correo).";
  }
  if (INSUFFICIENT.test(details)) {
    return "Tu wallet no tiene saldo suficiente para este pago. Carga saldo y vuelve a intentar.";
  }
  if (NO_TRUSTLINE.test(details)) {
    return "Tu wallet no tiene habilitado el activo del pago. Habilítalo y vuelve a intentar.";
  }
  if (NO_DESTINATION.test(details)) {
    return "La wallet del negocio no está activa en la red. Avísale al negocio.";
  }
  if (REJECTED.test(details)) {
    return "El pago se canceló. No se te cobró nada.";
  }
  if (CONFLICT.test(raw)) {
    return "Tienes un pago en proceso. Espera unos segundos y vuelve a intentar.";
  }
  return "No se pudo enviar el pago. Si acabas de intentar otro, espera unos segundos y vuelve a intentar.";
}

/** Registra en consola el detalle de un `sendPayment` fallido (Pollar a veces responde 409 sin cuerpo). */
export function logSendPaymentFailure(context: string, outcome: SendPaymentFailure): void {
  console.warn(
    `[${context}] sendPayment falló ${JSON.stringify({
      status: outcome.status,
      details: outcome.details,
      code: outcome.code,
      message: outcome.message,
      raw: outcome,
    })}`
  );
}
