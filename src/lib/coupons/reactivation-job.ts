import { Prisma } from "src/generated/prisma/client";
import { todayKey } from "src/lib/ads/days";
import prisma from "src/lib/db";
import { visitDayKey } from "src/lib/establishment/presentation";

import { generateCouponCode } from "./code";
import { REACTIVATION_JOB_NAME, readReactivationConfig } from "./config";
import {
  couponExpiresAt,
  episodeKey,
  mergeLastVisits,
  pickReactivationCandidates,
  type LastVisit,
} from "./reactivation-math";

export type ReactivationStats = {
  checked: number;
  issued: number;
  skipped: number;
  expired: number;
  failed: number;
};
export type ReactivationRun = { run_day: string; already_done: boolean; stats: ReactivationStats };

const MAX_CODE_ATTEMPTS = 3;
const EPISODE_CHUNK = 500;

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

type LastAtRow = { user_id: string; establishment_id: string; last_at: Date | null };

/**
 * Corre el job diario de reactivación. Es idempotente por varias capas:
 *
 * 1. `JobRun (job_name, run_day)` es único: si ya hay una corrida `done` del día no se
 *    hace nada; si quedó `running` o `failed` se reintenta (solo es una bitácora).
 * 2. Lo que realmente impide duplicados son las llaves únicas: `InactivityEpisode
 *    (user, tienda, last_visit_day)` y `Coupon.episode_id`. Un segundo proceso (o un
 *    reintento) que intente emitir el mismo episodio choca con P2002 y se cuenta como
 *    omitido, sin crear otro cupón.
 * 3. Cada candidato se emite en su propia transacción que re-lee el opt-in y las visitas:
 *    un opt-out o una visita nueva entre el cálculo y la emisión cancelan la emisión
 *    (nueva visita = el reloj se reinicia, el episodio viejo ya no aplica).
 * 4. Vencer cupones es un `updateMany` que se puede repetir sin efecto adicional.
 */
export async function runReactivationJob(
  opts: { now?: Date; env?: Record<string, string | undefined> } = {},
): Promise<ReactivationRun> {
  const now = opts.now ?? new Date();
  const today = todayKey(now);
  const cfg = readReactivationConfig(opts.env ?? process.env);
  const stats: ReactivationStats = { checked: 0, issued: 0, skipped: 0, expired: 0, failed: 0 };

  try {
    await prisma.jobRun.create({ data: { job_name: REACTIVATION_JOB_NAME, run_day: today } });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const run = await prisma.jobRun.findUnique({
      where: { job_name_run_day: { job_name: REACTIVATION_JOB_NAME, run_day: today } },
    });
    if (run?.status === "done") {
      return { run_day: today, already_done: true, stats: (run.stats ?? stats) as ReactivationStats };
    }
    await prisma.jobRun.update({
      where: { job_name_run_day: { job_name: REACTIVATION_JOB_NAME, run_day: today } },
      data: { status: "running", finished_at: null },
    });
  }

  try {
    const expired = await prisma.coupon.updateMany({
      where: { status: "issued", expires_at: { lte: now } },
      data: { status: "expired" },
    });
    stats.expired = expired.count;

    const optIns = await prisma.promoOptIn.findMany({
      where: { opted_in: true, user: { type: "user", status: "active" } },
      select: { user_id: true, establishment_id: true },
    });

    if (optIns.length > 0) {
      const lastVisits = await loadLastVisits(optIns);
      stats.checked = lastVisits.length;

      const byGap = pickReactivationCandidates({
        today,
        gapDays: cfg.gapDays,
        lastVisits,
        existingEpisodeKeys: new Set(),
      });
      const existing = new Set<string>();
      for (let i = 0; i < byGap.length; i += EPISODE_CHUNK) {
        const chunk = byGap.slice(i, i + EPISODE_CHUNK);
        const episodes = await prisma.inactivityEpisode.findMany({
          where: {
            OR: chunk.map((v) => ({
              user_id: v.user_id,
              establishment_id: v.establishment_id,
              last_visit_day: v.last_visit_day,
            })),
          },
          select: { user_id: true, establishment_id: true, last_visit_day: true },
        });
        for (const e of episodes) existing.add(episodeKey(e));
      }
      const candidates = pickReactivationCandidates({
        today,
        gapDays: cfg.gapDays,
        lastVisits,
        existingEpisodeKeys: existing,
      });

      for (const cand of candidates) {
        try {
          const outcome = await issueForCandidate(cand, today, now, cfg);
          if (outcome === "issued") stats.issued += 1;
          else stats.skipped += 1;
        } catch (error) {
          stats.failed += 1;
          console.error(
            `[reactivation] falló ${cand.user_id}/${cand.establishment_id}/${cand.last_visit_day}`,
            error,
          );
        }
      }
    }

    await prisma.jobRun.update({
      where: { job_name_run_day: { job_name: REACTIVATION_JOB_NAME, run_day: today } },
      data: { status: "done", stats, finished_at: now },
    });
    return { run_day: today, already_done: false, stats };
  } catch (error) {
    await prisma.jobRun
      .update({
        where: { job_name_run_day: { job_name: REACTIVATION_JOB_NAME, run_day: today } },
        data: { status: "failed", stats, finished_at: now },
      })
      .catch((e: unknown) => console.error("[reactivation] no se pudo marcar failed", e));
    throw error;
  }
}

/** Usuarios por consulta: muy por debajo del límite de parámetros de MySQL (65 535). */
const USER_CHUNK = 1000;

/**
 * Última visita de cada par (cliente, tienda) con opt-in. Consulta tienda por tienda y en
 * bloques de usuarios: no cruza todos los usuarios con todas las tiendas (eso leía pares sin
 * opt-in) y ninguna consulta crece sin límite.
 */
async function loadLastVisits(
  optIns: { user_id: string; establishment_id: string }[]
): Promise<LastVisit[]> {
  const usersByEst = new Map<string, string[]>();
  for (const o of optIns) {
    const list = usersByEst.get(o.establishment_id);
    if (list) list.push(o.user_id);
    else usersByEst.set(o.establishment_id, [o.user_id]);
  }

  const rows: LastVisit[] = [];
  for (const [establishmentId, users] of usersByEst) {
    for (let i = 0; i < users.length; i += USER_CHUNK) {
      const chunk = users.slice(i, i + USER_CHUNK);
      const [checkIns, charges] = await Promise.all([
        prisma.establishmentCheckIn.groupBy({
          by: ["user_id", "establishment_id"],
          where: { establishment_id: establishmentId, user_id: { in: chunk } },
          _max: { day: true },
        }),
        prisma.$queryRaw<LastAtRow[]>(Prisma.sql`
          SELECT claimed_by_user_id AS user_id, establishment_id,
                 MAX(COALESCE(pay_confirmed_at, updated_at)) AS last_at
          FROM \`Charge\`
          WHERE status = 'credited'
            AND establishment_id = ${establishmentId}
            AND claimed_by_user_id IN (${Prisma.join(chunk)})
          GROUP BY claimed_by_user_id, establishment_id`),
      ]);
      for (const c of checkIns) {
        if (c._max.day) {
          rows.push({ user_id: c.user_id, establishment_id: c.establishment_id, last_visit_day: c._max.day });
        }
      }
      for (const c of charges) {
        if (c.last_at) {
          rows.push({
            user_id: c.user_id,
            establishment_id: c.establishment_id,
            last_visit_day: visitDayKey(new Date(c.last_at)),
          });
        }
      }
    }
  }
  return mergeLastVisits(rows);
}

async function issueForCandidate(
  cand: LastVisit,
  today: string,
  now: Date,
  cfg: { couponDays: number; benefit: string },
): Promise<"issued" | "skipped"> {
  return prisma.$transaction(async (tx) => {
    // Nada tras un opt-out: se re-lee dentro de la transacción.
    const optIn = await tx.promoOptIn.findUnique({
      where: { user_id_establishment_id: { user_id: cand.user_id, establishment_id: cand.establishment_id } },
      select: { opted_in: true },
    });
    if (!optIn?.opted_in) return "skipped";

    // Una visita más nueva reinicia el reloj: este episodio ya no aplica.
    const ci = await tx.establishmentCheckIn.aggregate({
      where: { user_id: cand.user_id, establishment_id: cand.establishment_id },
      _max: { day: true },
    });
    if (ci._max.day && ci._max.day > cand.last_visit_day) return "skipped";
    const ch = await tx.$queryRaw<LastAtRow[]>(Prisma.sql`
      SELECT claimed_by_user_id AS user_id, establishment_id,
             MAX(COALESCE(pay_confirmed_at, updated_at)) AS last_at
      FROM \`Charge\`
      WHERE status = 'credited'
        AND claimed_by_user_id = ${cand.user_id}
        AND establishment_id = ${cand.establishment_id}
      GROUP BY claimed_by_user_id, establishment_id`);
    const lastCharge = ch[0]?.last_at;
    if (lastCharge && visitDayKey(new Date(lastCharge)) > cand.last_visit_day) return "skipped";

    let episodeId: string;
    try {
      const ep = await tx.inactivityEpisode.create({
        data: {
          user_id: cand.user_id,
          establishment_id: cand.establishment_id,
          last_visit_day: cand.last_visit_day,
          detected_day: today,
        },
        select: { episode_id: true },
      });
      episodeId = ep.episode_id;
    } catch (err) {
      if (isUniqueViolation(err)) return "skipped"; // otro proceso ya lo emitió
      throw err;
    }

    const est = await tx.establishment.findUnique({
      where: { establishment_id: cand.establishment_id },
      select: { name: true },
    });
    const title = `Te extrañamos en ${est?.name ?? "tu lugar favorito"}`;
    const expiresAt = couponExpiresAt(now, cfg.couponDays);

    let coupon: { coupon_id: string; code: string } | null = null;
    for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS && !coupon; attempt++) {
      try {
        coupon = await tx.coupon.create({
          data: {
            user_id: cand.user_id,
            establishment_id: cand.establishment_id,
            episode_id: episodeId,
            code: generateCouponCode(),
            title,
            benefit: cfg.benefit,
            expires_at: expiresAt,
          },
          select: { coupon_id: true, code: true },
        });
      } catch (err) {
        if (!isUniqueViolation(err) || attempt === MAX_CODE_ATTEMPTS) throw err;
      }
    }
    if (!coupon) throw new Error("No se pudo generar un código de cupón único.");

    await tx.inboxMessage.create({
      data: {
        user_id: cand.user_id,
        kind: "coupon",
        title,
        body: `${cfg.benefit}. Úsalo antes del ${visitDayKey(expiresAt)}. Código: ${coupon.code}.`,
        coupon_id: coupon.coupon_id,
      },
    });
    return "issued";
  });
}
