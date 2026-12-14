import { Prisma } from "src/generated/prisma/client";
import prisma from "src/lib/db";
import {
  AD_BOOKING_AWAITING,
  AD_BOOKING_CONFIRMED,
  AD_BOOKING_EXPIRED,
} from "src/lib/ads/config";
import { countPerDay, occupyingWhere } from "src/lib/ads/occupancy";
import { readHorizonUrl, TX_HASH_PATTERN } from "src/lib/charges/settlement/config";
import { verifyPaymentOnChain } from "src/lib/charges/settlement/horizon";
import { assetFromColumns } from "src/lib/charges/settlement/intent";

export type SettleAdBookingResult =
  | { ok: true; booking_id: string; start_day: string; end_day: string }
  | { ok: false; status: number; error: string; retry?: boolean };

const REASON_MESSAGE = {
  failed: "La transferencia falló en la red.",
  memo_mismatch: "La transferencia no corresponde a este anuncio.",
  no_matching_payment: "La transferencia no llegó a la wallet de Tonki.",
  underpaid: "La transferencia es menor al precio del anuncio.",
} as const;

const USED = "Esta transferencia ya se usó.";

class SlotFullError extends Error {}

/**
 * Verifica en Horizon el pago de una reserva y la confirma. Nunca confía en el cliente.
 * Cobro doble imposible: `pay_tx_hash` es único y el cambio de estado es condicional, así que
 * dos confirmaciones a la vez (o un hash usado en otra reserva) dejan una sola confirmada.
 * Un pago válido que llega después de vencer el apartado también se confirma.
 */
export async function settleAdBooking(
  adminId: string,
  bookingId: string,
  txHash: string | null,
  deps: { verify?: typeof verifyPaymentOnChain; horizonUrl?: string; now?: () => Date } = {}
): Promise<SettleAdBookingResult> {
  const hash = (txHash?.trim() ?? "").toLowerCase();
  if (!TX_HASH_PATTERN.test(hash)) {
    return { ok: false, status: 400, error: "Falta el hash de la transferencia." };
  }

  const booking = await prisma.adBooking.findFirst({
    where: { booking_id: bookingId, admin_id: adminId },
    include: { placement: { select: { capacity_per_day: true } } },
  });
  if (!booking) return { ok: false, status: 404, error: "No encontramos esa reserva." };

  const done = { ok: true as const, booking_id: booking.booking_id, start_day: booking.start_day, end_day: booking.end_day };
  if (booking.status === AD_BOOKING_CONFIRMED) {
    return booking.pay_tx_hash === hash ? done : { ok: false, status: 409, error: "Esta reserva ya está pagada." };
  }
  if (booking.status !== AD_BOOKING_AWAITING && booking.status !== AD_BOOKING_EXPIRED) {
    return { ok: false, status: 409, error: "Esta reserva se canceló." };
  }

  const usedElsewhere = await prisma.adBooking.findUnique({
    where: { pay_tx_hash: hash },
    select: { booking_id: true },
  });
  if (usedElsewhere) return { ok: false, status: 409, error: USED };

  const asset = assetFromColumns(booking.pay_asset_code, booking.pay_asset_issuer);
  if (!asset || !booking.pay_amount || !booking.pay_destination || !booking.pay_memo) {
    return { ok: false, status: 409, error: "A esta reserva le falta el pago. Crea otra." };
  }

  const admin = await prisma.user.findUnique({
    where: { user_id: adminId },
    select: { wallet_address: true },
  });
  const verification = await (deps.verify ?? verifyPaymentOnChain)(
    deps.horizonUrl ?? readHorizonUrl(booking.pay_network === "mainnet" ? "mainnet" : "testnet"),
    {
      hash,
      destination: booking.pay_destination,
      memo: booking.pay_memo,
      asset,
      minAmount: booking.pay_amount,
      payerAddress: admin?.wallet_address?.trim() || null,
    }
  );
  if (!verification.ok) {
    if (verification.reason === "not_found" || verification.reason === "unavailable") {
      return { ok: false, status: 202, retry: true, error: "Esperando que la red confirme tu transferencia." };
    }
    const message =
      verification.reason in REASON_MESSAGE
        ? REASON_MESSAGE[verification.reason as keyof typeof REASON_MESSAGE]
        : "No pudimos verificar la transferencia.";
    return { ok: false, status: 402, error: message };
  }

  const now = (deps.now ?? (() => new Date()))();
  const capacity = booking.placement.capacity_per_day;
  const holdLost = booking.hold_expires_at.getTime() <= now.getTime();

  try {
    const marked = await prisma.$transaction(async (tx) => {
      if (capacity !== null && holdLost) {
        // Se le venció el apartado: alguien pudo tomar su lugar mientras pagaba.
        await tx.$queryRaw`SELECT placement_id FROM AdPlacement WHERE placement_id = ${booking.placement_id} FOR UPDATE`;
        const taken = await tx.adBooking.findMany({
          where: {
            ...occupyingWhere(booking.placement_id, booking.start_day, booking.end_day, now),
            NOT: { booking_id: booking.booking_id },
          },
          select: { start_day: true, end_day: true },
        });
        const counts = countPerDay(taken, booking.start_day, booking.end_day);
        if ([...counts.values()].some((n) => n >= capacity)) throw new SlotFullError();
      }
      return tx.adBooking.updateMany({
        where: {
          booking_id: booking.booking_id,
          status: { in: [AD_BOOKING_AWAITING, AD_BOOKING_EXPIRED] },
          pay_tx_hash: null,
        },
        data: { status: AD_BOOKING_CONFIRMED, pay_tx_hash: hash, pay_confirmed_at: now },
      });
    });
    if (marked.count === 1) return done;
  } catch (err) {
    if (err instanceof SlotFullError) {
      console.error(`[anuncios] pago ${hash} de ${booking.booking_id} llegó sin lugar disponible`);
      return { ok: false, status: 409, error: "El pago llegó, pero ya no hay lugar en esas fechas. Escríbenos para resolverlo." };
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return { ok: false, status: 409, error: USED };
    }
    throw err;
  }

  // Otra petición la confirmó primero: si fue con este mismo hash, es el mismo pago.
  const after = await prisma.adBooking.findUnique({
    where: { booking_id: booking.booking_id },
    select: { status: true, pay_tx_hash: true },
  });
  if (after?.status === AD_BOOKING_CONFIRMED && after.pay_tx_hash === hash) return done;
  return { ok: false, status: 409, error: "Esta reserva ya está pagada." };
}
