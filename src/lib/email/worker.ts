import { EmailLogStatus, Prisma } from "@/generated/prisma/client";
import { randomUUID } from "node:crypto";

import {
  BOOKING_REMINDER_SCAN_INTERVAL_MS,
  enqueueBookingReminder24hJobs,
} from "@/features/booking/lib/booking-reminders";
import { deliverEmailLog } from "@/lib/email/delivery";
import { getEmailWorkerStaleBefore } from "@/lib/email/booking-delivery-fence";
import { prisma } from "@/lib/prisma";
import { cleanupExpiredRateLimitReservations } from "@/lib/security/rate-limit-reservation-cleanup";
import { reconcileUnmatchedResendWebhookEvents } from "@/lib/email/resend-webhooks";
import { runLogStorageGrowthCheck } from "@/lib/logging/log-storage-monitor";
import { cleanupExpiredPushoverCooldowns } from "@/lib/notifications/pushover-cooldown";
import { alertLogSinkFailure } from "@/lib/logging/logging-alerts";

const WORKER_BATCH_SIZE = 10;
const WORKER_IDLE_DELAY_MS = 5_000;
const MAX_ITERATIONS_PER_RUN = 1_000;
const RATE_LIMIT_CLEANUP_INTERVAL_MS = 15 * 60 * 1_000;
const UNMATCHED_WEBHOOK_SCAN_INTERVAL_MS = 60 * 1_000;
const UNMATCHED_WEBHOOK_MIN_AGE_MS = 5 * 60 * 1_000;
const UNMATCHED_WEBHOOK_BATCH_SIZE = 50;
const EMAIL_WORKER_HEARTBEAT_ID = "email-delivery";
const EMAIL_WORKER_HEARTBEAT_INTERVAL_MS = 30 * 1_000;
const LOG_STORAGE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000;
const LOG_STORAGE_CHECK_RETRY_MS = 60 * 60 * 1_000;

export type EmailWorkerConfig = {
  once?: boolean;
};

type ClaimedEmailLog = {
  id: string;
  processingToken: string;
};

async function claimDueEmailLogs(limit: number): Promise<ClaimedEmailLog[]> {
  const now = new Date();
  const staleBefore = getEmailWorkerStaleBefore(now);

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "EmailLog"
      WHERE "status" = ${EmailLogStatus.PENDING}
        AND "nextAttemptAt" <= ${now}
        AND ("processingStartedAt" IS NULL OR "processingStartedAt" < ${staleBefore})
      ORDER BY "createdAt" ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    `);

    const claimed: ClaimedEmailLog[] = [];

    for (const row of rows) {
      const processingToken = randomUUID();
      const updated = await tx.emailLog.update({
        where: {
          id: row.id,
        },
        data: {
          attemptCount: {
            increment: 1,
          },
          processingStartedAt: now,
          processingToken,
        },
        select: {
          id: true,
          processingToken: true,
        },
      });

      const claimedProcessingToken = updated.processingToken;
      if (!claimedProcessingToken) {
        throw new Error(`Claim e-mailu ${updated.id} nevytvořil processing token.`);
      }

      claimed.push({
        id: updated.id,
        processingToken: claimedProcessingToken,
      });
    }

    return claimed;
  });
}

export async function runEmailDeliveryWorkerOnce() {
  let processed = 0;

  while (processed < MAX_ITERATIONS_PER_RUN) {
    const batch = await claimDueEmailLogs(WORKER_BATCH_SIZE);

    if (batch.length === 0) {
      break;
    }

    for (const emailLog of batch) {
      await deliverEmailLog(emailLog.id, emailLog.processingToken);
      processed += 1;
    }
  }

  return processed;
}

/** Obnoví omezenou dávku již ověřených, dosud nespárovaných webhooků. */
export async function runUnmatchedResendWebhookRecoveryOnce(
  now = new Date(),
  notifyDeliveryIssue?: (input: {
    emailLogId: string;
    bookingId: string | null;
    emailType: string;
    isReminder: boolean;
  }) => Promise<void>,
) {
  const staleBefore = new Date(now.getTime() - UNMATCHED_WEBHOOK_MIN_AGE_MS);
  const candidates = await prisma.emailProviderWebhookEvent.findMany({
    where: {
      provider: "resend",
      outcome: "UNMATCHED",
      providerMessageId: { not: null },
      processedAt: { lte: staleBefore },
    },
    orderBy: [{ processedAt: "asc" }, { id: "asc" }],
    take: UNMATCHED_WEBHOOK_BATCH_SIZE,
    select: { providerMessageId: true },
  });
  const messageIds = [...new Set(candidates.flatMap((event) => event.providerMessageId ? [event.providerMessageId] : []))];
  let reconciled = 0;
  let failed = 0;

  for (const providerMessageId of messageIds) {
    try {
      const result = await reconcileUnmatchedResendWebhookEvents(providerMessageId, notifyDeliveryIssue);
      reconciled += result.reconciled;
    } catch (error) {
      failed += 1;
      console.error("Periodic Resend webhook recovery failed", {
        operation: "reconcile-unmatched-resend-webhook-events",
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  return { candidates: candidates.length, messageIds: messageIds.length, reconciled, failed };
}

export async function recordEmailWorkerHeartbeat(now = new Date()) {
  await prisma.emailWorkerHeartbeat.upsert({
    where: { id: EMAIL_WORKER_HEARTBEAT_ID },
    create: { id: EMAIL_WORKER_HEARTBEAT_ID, heartbeatAt: now, nodeVersion: process.version },
    update: { heartbeatAt: now, nodeVersion: process.version },
  });
}

async function withEmailWorkerHeartbeat<T>(work: () => Promise<T>) {
  let writeInProgress = false;
  const timer = setInterval(() => {
    if (writeInProgress) return;
    writeInProgress = true;
    void recordEmailWorkerHeartbeat().catch((error) => {
      console.error("Email worker heartbeat failed", {
        operation: "write-email-worker-heartbeat",
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }).finally(() => {
      writeInProgress = false;
    });
  }, EMAIL_WORKER_HEARTBEAT_INTERVAL_MS);

  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

export async function runEmailDeliveryWorkerBatchOnce(
  deliver: typeof deliverEmailLog = deliverEmailLog,
) {
  const batch = await claimDueEmailLogs(1);
  for (const emailLog of batch) {
    await deliver(emailLog.id, emailLog.processingToken);
  }
  return batch.length;
}

export async function runBookingReminderSchedulerOnce(now = new Date()) {
  const result = await enqueueBookingReminder24hJobs(now);

  console.info("Booking reminder 24h scan finished", {
    at: now.toISOString(),
    foundBookings: result.foundBookings,
    enqueued: result.enqueued,
    failed: result.failed,
  });

  return result;
}

export async function runRateLimitReservationCleanupOnce(now = new Date()) {
  const deleted = await cleanupExpiredRateLimitReservations(prisma, now);

  if (deleted > 0) {
    console.info("Rate-limit reservation cleanup finished", {
      at: now.toISOString(),
      deleted,
    });
  }

  return deleted;
}

export async function startEmailDeliveryWorker() {
  let nextReminderScanAt = 0;
  let nextRateLimitCleanupAt = 0;
  let nextUnmatchedWebhookScanAt = 0;
  let nextLogStorageCheckAt = 0;

  while (true) {
    const now = Date.now();

    try {
      await recordEmailWorkerHeartbeat(new Date(now));
    } catch (error) {
      console.error("Email worker heartbeat failed", {
        operation: "write-email-worker-heartbeat",
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }

    if (now >= nextReminderScanAt) {
      try {
        await runBookingReminderSchedulerOnce(new Date(now));
      } catch (error) {
        console.error("Booking reminder scheduler failed", {
          operation: "enqueue-booking-reminders",
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      }
      nextReminderScanAt = now + BOOKING_REMINDER_SCAN_INTERVAL_MS;
    }

    if (now >= nextUnmatchedWebhookScanAt) {
      try {
        await runUnmatchedResendWebhookRecoveryOnce(new Date(now));
      } catch (error) {
        console.error("Periodic Resend webhook scan failed", {
          operation: "scan-unmatched-resend-webhooks",
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      }
      nextUnmatchedWebhookScanAt = now + UNMATCHED_WEBHOOK_SCAN_INTERVAL_MS;
    }

    if (now >= nextRateLimitCleanupAt) {
      try {
        await runRateLimitReservationCleanupOnce(new Date(now));
      } catch (error) {
        console.error("Rate-limit reservation cleanup failed", {
          operation: "cleanup-expired-rate-limit-reservations",
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      }
      try {
        await cleanupExpiredPushoverCooldowns(new Date(now));
      } catch (error) {
        console.error("Pushover cooldown cleanup failed", {
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
      }
      nextRateLimitCleanupAt = now + RATE_LIMIT_CLEANUP_INTERVAL_MS;
    }

    if (now >= nextLogStorageCheckAt) {
      try {
        const result = await runLogStorageGrowthCheck(new Date(now));
        nextLogStorageCheckAt = now - (now % LOG_STORAGE_CHECK_INTERVAL_MS) + LOG_STORAGE_CHECK_INTERVAL_MS;
        console.info("Log table size check finished", {
          at: new Date(now).toISOString(),
          baselineReady: result.baselineReady,
          alerts: result.alerts.length,
        });
      } catch (error) {
        nextLogStorageCheckAt = now + LOG_STORAGE_CHECK_RETRY_MS;
        console.error("Log table size check failed", {
          errorName: error instanceof Error ? error.name : "UnknownError",
        });
        await alertLogSinkFailure("LOG_MONITOR");
      }
    }

    // One send per iteration lets reminder and reconciliation schedules run
    // between messages even while the outbox remains continuously busy.
    const processed = await withEmailWorkerHeartbeat(runEmailDeliveryWorkerBatchOnce);

    if (processed === 0) {
      await new Promise((resolve) => setTimeout(resolve, WORKER_IDLE_DELAY_MS));
    }
  }
}
