import type { PaymentIntent } from "src/lib/charges/types";

/** Pago a firmar para un anuncio. El precio ya está en el activo: no hay tipo de cambio. */
export type AdPaymentIntent = Omit<PaymentIntent, "rate_mxn">;

export type AdBookingView = {
  booking_id: string;
  placement_code: string;
  establishment_id: string;
  start_day: string;
  end_day: string;
  days: number;
  price_per_day: string;
  amount: string;
  asset_code: string;
  target_type: string;
  target_post_id: string | null;
  title: string;
  image_url: string | null;
  /** Estado real: una reserva sin pagar con el apartado vencido sale como expired. */
  status: string;
  hold_expires_at: string;
  pay_tx_hash: string | null;
  pay_confirmed_at: string | null;
  created_at: string;
};

export type AvailabilityDay = {
  day: string;
  price_per_day: string;
  /** Reservas que ocupan el día: confirmadas y apartados vigentes. */
  booked: number;
  /** null = sin límite. */
  capacity: number | null;
  available: boolean;
};
