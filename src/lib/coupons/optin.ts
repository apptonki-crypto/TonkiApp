import prisma from "src/lib/db";

export type SetPromoOptInResult =
  | { ok: true; opt_in: { establishment_id: string; opted_in: boolean } }
  | { ok: false; status: 404; error: string };

/** Activa o desactiva las promociones de un local para el cliente (una fila por cliente y local). */
export async function setPromoOptIn(
  userId: string,
  establishmentId: string,
  optedIn: boolean,
  now: Date = new Date()
): Promise<SetPromoOptInResult> {
  const est = await prisma.establishment.findUnique({
    where: { establishment_id: establishmentId },
    select: { establishment_id: true },
  });
  if (!est) return { ok: false, status: 404, error: "Ese local no existe." };

  const stamp = optedIn ? { opted_in_at: now } : { opted_out_at: now };
  await prisma.promoOptIn.upsert({
    where: { user_id_establishment_id: { user_id: userId, establishment_id: establishmentId } },
    create: { user_id: userId, establishment_id: establishmentId, opted_in: optedIn, ...stamp },
    update: { opted_in: optedIn, ...stamp },
  });
  return { ok: true, opt_in: { establishment_id: establishmentId, opted_in: optedIn } };
}
