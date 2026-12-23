import { randomUUID } from "node:crypto";

import { prisma } from "@/lib/prisma";

export type AtomicRateLimitResult = {
  allowed: boolean;
  attempts: number;
  reservationId?: string;
  failure?: "fingerprint-unavailable";
};

const sourceKeyDiagnosticAt = new Map<string, number>();
const SOURCE_KEY_DIAGNOSTIC_INTERVAL_MS = 60_000;

function logMissingSourceKey(scope: string, now: Date) {
  const lastLoggedAt = sourceKeyDiagnosticAt.get(scope) ?? 0;
  if (now.getTime() - lastLoggedAt < SOURCE_KEY_DIAGNOSTIC_INTERVAL_MS) return;
  sourceKeyDiagnosticAt.set(scope, now.getTime());
  console.error("Rate limit requires a trusted source key.", { scope });
}

/**
 * Sliding-window gate. The advisory transaction lock serializes one
 * (scope, sourceKey) bucket across processes.
 */
export async function consumeAtomicRateLimit({
  scope,
  sourceKey,
  limit,
  windowMs,
  now = new Date(),
  requireSourceKey = false,
}: {
  scope: string;
  sourceKey?: string;
  limit: number;
  windowMs: number;
  now?: Date;
  requireSourceKey?: boolean;
}): Promise<AtomicRateLimitResult> {
  if (!sourceKey) {
    if (requireSourceKey) {
      logMissingSourceKey(scope, now);
      return { allowed: false, attempts: 0, failure: "fingerprint-unavailable" };
    }
    return { allowed: true, attempts: 0 };
  }

  const expiresAt = new Date(now.getTime() + windowMs);
  const lockKey = `${scope}:${sourceKey}`;

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    await tx.rateLimitReservation.deleteMany({
      where: { scope, sourceKey, expiresAt: { lte: now } },
    });
    const attempts = await tx.rateLimitReservation.count({
      where: { scope, sourceKey, expiresAt: { gt: now } },
    });

    if (attempts >= limit) {
      return { allowed: false, attempts };
    }

    const reservationId = randomUUID();
    await tx.rateLimitReservation.create({
      data: { id: reservationId, scope, sourceKey, expiresAt },
    });
    return { allowed: true, attempts: attempts + 1, reservationId };
  }, { maxWait: 10_000, timeout: 10_000 });
}

/** Releases a provisional reservation for outcomes that historically did not count. */
export async function releaseAtomicRateLimitReservation(reservationId?: string) {
  if (reservationId) {
    await prisma.rateLimitReservation.deleteMany({ where: { id: reservationId } });
  }
}
