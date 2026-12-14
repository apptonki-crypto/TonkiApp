import { AD_BOOKING_AWAITING, AD_BOOKING_EXPIRED } from "src/lib/ads/config";
import type { AdBookingView } from "src/lib/ads/types";

type BookingRow = {
  booking_id: string;
  establishment_id: string;
  start_day: string;
  end_day: string;
  days: number;
  price_per_day: { toFixed(n: number): string };
  amount: { toFixed(n: number): string };
  target_type: string;
  target_post_id: string | null;
  title: string;
  image_url: string | null;
  status: string;
  hold_expires_at: Date;
  pay_asset_code: string | null;
  pay_tx_hash: string | null;
  pay_confirmed_at: Date | null;
  created_at: Date;
  placement: { code: string; price_asset_code: string };
};

/** Estado real: sin pagar y con el apartado vencido = expired, aunque la fila aún diga awaiting. */
export function effectiveBookingStatus(row: { status: string; hold_expires_at: Date }, now: Date): string {
  if (row.status === AD_BOOKING_AWAITING && row.hold_expires_at.getTime() <= now.getTime()) {
    return AD_BOOKING_EXPIRED;
  }
  return row.status;
}

export function toBookingView(row: BookingRow, now: Date): AdBookingView {
  return {
    booking_id: row.booking_id,
    placement_code: row.placement.code,
    establishment_id: row.establishment_id,
    start_day: row.start_day,
    end_day: row.end_day,
    days: row.days,
    price_per_day: row.price_per_day.toFixed(7),
    amount: row.amount.toFixed(7),
    asset_code: row.pay_asset_code ?? row.placement.price_asset_code,
    target_type: row.target_type,
    target_post_id: row.target_post_id,
    title: row.title,
    image_url: row.image_url,
    status: effectiveBookingStatus(row, now),
    hold_expires_at: row.hold_expires_at.toISOString(),
    pay_tx_hash: row.pay_tx_hash,
    pay_confirmed_at: row.pay_confirmed_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
  };
}

export const bookingViewSelect = {
  booking_id: true,
  establishment_id: true,
  start_day: true,
  end_day: true,
  days: true,
  price_per_day: true,
  amount: true,
  target_type: true,
  target_post_id: true,
  title: true,
  image_url: true,
  status: true,
  hold_expires_at: true,
  pay_asset_code: true,
  pay_tx_hash: true,
  pay_confirmed_at: true,
  created_at: true,
  placement: { select: { code: true, price_asset_code: true } },
} as const;
