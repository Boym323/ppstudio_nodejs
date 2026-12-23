import { createHmac } from "node:crypto";

import { env } from "@/config/env";
import { prisma } from "@/lib/prisma";

export const PUBLIC_BOOKING_RATE_LIMIT_NOTIFICATION_TYPE = "PUBLIC_BOOKING_RATE_LIMITED";
export const PUBLIC_BOOKING_RATE_LIMIT_COOLDOWN_MS = 10 * 60 * 1000;

const PUSHOVER_COOLDOWN_RETENTION_MS = 24 * 60 * 60 * 1000;

export function getBookingEmailCooldownKey(normalizedEmail: string) {
  return createHmac("sha256", env.ADMIN_SESSION_SECRET)
    .update("pushover:public-booking-rate-limit:email:")
    .update(normalizedEmail)
    .digest("hex");
}

export async function cleanupExpiredPushoverCooldowns(now: Date) {
  const cutoff = new Date(now.getTime() - PUSHOVER_COOLDOWN_RETENTION_MS);
  await prisma.$executeRaw`
    DELETE FROM "PushoverNotificationCooldown"
    WHERE "id" IN (
      SELECT "id" FROM "PushoverNotificationCooldown"
      WHERE "lastSentAt" < ${cutoff}
      ORDER BY "lastSentAt", "id"
      LIMIT 500
      FOR UPDATE SKIP LOCKED
    )
  `;
}

/**
 * Atomically reserves a notification cooldown for one event and source.
 * The advisory transaction lock makes the check-and-update safe across
 * concurrent requests and separate application instances.
 */
export async function claimPushoverNotificationCooldown({
  eventType,
  sourceKey,
  cooldownMs,
  now = new Date(),
}: {
  eventType: string;
  sourceKey: string;
  cooldownMs: number;
  now?: Date;
}) {
  const lockKey = `pushover-notification:${eventType}:${sourceKey}`;

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;

    const existing = await tx.pushoverNotificationCooldown.findUnique({
      where: {
        eventType_sourceKey: {
          eventType,
          sourceKey,
        },
      },
    });

    if (existing && now.getTime() - existing.lastSentAt.getTime() < cooldownMs) {
      return false;
    }

    // Cleanup can remove an expired row between the lookup and this write.
    await tx.pushoverNotificationCooldown.upsert({
      where: { eventType_sourceKey: { eventType, sourceKey } },
      update: { lastSentAt: now },
      create: { eventType, sourceKey, lastSentAt: now, createdAt: now },
    });

    return true;
  }, { maxWait: 10_000, timeout: 10_000 });
}
