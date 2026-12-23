import {
  BookingActionTokenType,
  BookingStatus,
  EmailAudience,
  EmailLogStatus,
  EmailLogType,
  Prisma,
} from "@/generated/prisma/client";

import { env } from "@/config/env";
import { getSafeErrorLogFields } from "@/lib/logging/safe-error";
import { sendOwnerPushover } from "@/lib/notifications/pushover-core";
import { prisma } from "@/lib/prisma";
import { scrubSensitiveEmailPayload } from "@/lib/email/payload-security";

import {
  buildBookingActionToken,
  buildBookingCancellationUrl,
  buildBookingManagementUrl,
  buildBookingSelfServiceActionExpiry,
} from "./booking-action-tokens";

const BOOKING_REMINDER_24H_WINDOW_START_HOURS = 25;
const BOOKING_REMINDER_24H_WINDOW_END_HOURS = 26;
const BOOKING_REMINDER_24H_MAX_ITERATIONS = 1_000;

export const BOOKING_REMINDER_SCAN_INTERVAL_MS = 5 * 60 * 1000;

export type BookingReminder24hWindow = {
  windowStart: Date;
  windowEnd: Date;
};

export type BookingReminderCandidate = {
  id: string;
  clientId: string;
  clientEmailSnapshot: string;
  communicationGeneration: number;
  clientNameSnapshot: string;
  status: BookingStatus;
  serviceId: string;
  serviceNameSnapshot: string;
  scheduledStartsAt: Date;
  scheduledEndsAt: Date;
};

export type BookingReminder24hEnqueueWindowPosition = "before" | "in" | "after";

export type EnqueueBookingReminder24hJobResult = {
  created: boolean;
  reason?: string;
};

type EnqueueBookingReminder24hOptions = {
  /** Aktualizuj tento aktuální pending log místo zakládání duplicity. */
  existingPendingReminderId?: string;
};

export type EnqueueBookingReminder24hResult = {
  foundBookings: number;
  enqueued: number;
  failed: number;
};

export function hasReminderAttemptInGeneration(
  attempts: ReadonlyArray<{ communicationGeneration: number }>,
  generation: number,
) {
  return attempts.some((attempt) => attempt.communicationGeneration === generation);
}

export function getBookingReminder24hWindow(now = new Date()): BookingReminder24hWindow {
  const windowStart = new Date(
    now.getTime() + BOOKING_REMINDER_24H_WINDOW_START_HOURS * 60 * 60 * 1000,
  );
  const windowEnd = new Date(
    now.getTime() + BOOKING_REMINDER_24H_WINDOW_END_HOURS * 60 * 60 * 1000,
  );

  return {
    windowStart,
    windowEnd,
  };
}

export function getBookingReminder24hEnqueueWindowPosition(
  scheduledStartsAt: Date,
  now = new Date(),
): BookingReminder24hEnqueueWindowPosition {
  const { windowStart, windowEnd } = getBookingReminder24hWindow(now);

  if (scheduledStartsAt > windowEnd) {
    return "before";
  }

  if (scheduledStartsAt >= windowStart) {
    return "in";
  }

  return "after";
}

export async function getBookingsFor24hReminder(now = new Date()): Promise<BookingReminderCandidate[]> {
  const { windowEnd } = getBookingReminder24hWindow(now);

  return prisma.booking.findMany({
    where: {
      status: BookingStatus.CONFIRMED,
      clientEmailSnapshot: {
        not: "",
      },
      reminder24hSentAt: null,
      scheduledStartsAt: {
        gt: now,
        lte: windowEnd,
      },
    },
    orderBy: {
      scheduledStartsAt: "asc",
    },
    select: {
      id: true,
      clientId: true,
      clientEmailSnapshot: true,
      communicationGeneration: true,
      clientNameSnapshot: true,
      status: true,
      serviceId: true,
      serviceNameSnapshot: true,
      scheduledStartsAt: true,
      scheduledEndsAt: true,
    },
  });
}

function buildExcludedBookingIdsClause(excludedBookingIds: string[]) {
  if (excludedBookingIds.length === 0) {
    return Prisma.empty;
  }

  return Prisma.sql`AND booking."id" NOT IN (${Prisma.join(excludedBookingIds)})`;
}

async function claimNextBookingFor24hReminder(
  tx: Prisma.TransactionClient,
  now: Date,
  excludedBookingIds: string[],
): Promise<BookingReminderCandidate | null> {
  const { windowEnd } = getBookingReminder24hWindow(now);
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT booking."id"
    FROM "Booking" AS booking
    WHERE booking."status" = ${BookingStatus.CONFIRMED}
      AND trim(booking."clientEmailSnapshot") <> ''
      AND booking."reminder24hSentAt" IS NULL
      AND booking."scheduledStartsAt" > ${now}
      AND booking."scheduledStartsAt" <= ${windowEnd}
      ${buildExcludedBookingIdsClause(excludedBookingIds)}
    ORDER BY booking."scheduledStartsAt" ASC, booking."createdAt" ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  `);

  const bookingId = rows[0]?.id;

  if (!bookingId) {
    return null;
  }

  return tx.booking.findUnique({
    where: {
      id: bookingId,
    },
    select: {
      id: true,
      clientId: true,
      clientEmailSnapshot: true,
      communicationGeneration: true,
      clientNameSnapshot: true,
      status: true,
      serviceId: true,
      serviceNameSnapshot: true,
      scheduledStartsAt: true,
      scheduledEndsAt: true,
    },
  });
}

function isCurrentReminderPayload(
  payload: Prisma.JsonValue | null,
  booking: BookingReminderCandidate,
  recipientEmail?: string,
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }

  return (
    payload.bookingId === booking.id
    && payload.serviceId === booking.serviceId
    && payload.scheduledStartsAt === booking.scheduledStartsAt.toISOString()
    && payload.scheduledEndsAt === booking.scheduledEndsAt.toISOString()
    && (!recipientEmail || recipientEmail.trim() === booking.clientEmailSnapshot.trim())
  );
}

/**
 * Vytvoří kanonický reminder pro konkrétní, aktuálně zamčený booking.
 * Scheduler i service-change používají stejnou token/payload/outbox cestu.
 */
export async function enqueueBookingReminder24hForBooking(
  tx: Prisma.TransactionClient,
  booking: BookingReminderCandidate,
  now = new Date(),
  options: EnqueueBookingReminder24hOptions = {},
): Promise<EnqueueBookingReminder24hJobResult> {
  const preflight = evaluateBookingReminderDelivery({
    bookingStatus: booking.status,
    reminder24hSentAt: null,
    scheduledStartsAt: booking.scheduledStartsAt,
    now,
  });

  if (!preflight.shouldSend) {
    return {
      created: false,
      reason: preflight.reason,
    };
  }

  if (!booking.clientEmailSnapshot.trim()) {
    return {
      created: false,
      reason: "Booking has no client email address.",
    };
  }

  const pendingReminders = await tx.emailLog.findMany({
    where: {
      bookingId: booking.id,
      type: EmailLogType.BOOKING_REMINDER,
      audience: EmailAudience.CLIENT,
      status: { in: [EmailLogStatus.PENDING, EmailLogStatus.FAILED] },
    },
    select: {
      id: true,
      status: true,
      communicationGeneration: true,
      recipientEmail: true,
      processingStartedAt: true,
      payload: true,
      deliverySnapshot: true,
      deliveryFirstAttemptAt: true,
      attemptCount: true,
    },
  });

  // Jakýkoli pokus aktuální komunikační generace blokuje automatické
  // vytvoření dalšího jobu. Platí to i pro retry a terminální/nejistý výsledek;
  // nový pokus vyžaduje změnu generace nebo explicitní ruční resend.
  const currentGenerationAttempt = pendingReminders.find((reminder) => (
    reminder.communicationGeneration === booking.communicationGeneration
  ));
  const canRefreshUnattemptedCurrentRow = Boolean(
    pendingReminders.filter((reminder) => reminder.communicationGeneration === booking.communicationGeneration).length === 1
    &&
    options.existingPendingReminderId
    && currentGenerationAttempt?.id === options.existingPendingReminderId
    && currentGenerationAttempt.status === EmailLogStatus.PENDING
    && currentGenerationAttempt.attemptCount === 0
    && currentGenerationAttempt.deliverySnapshot === null
    && currentGenerationAttempt.deliveryFirstAttemptAt === null
    && currentGenerationAttempt.processingStartedAt === null
  );
  if (
    hasReminderAttemptInGeneration(pendingReminders, booking.communicationGeneration)
    && !canRefreshUnattemptedCurrentRow
  ) {
    return {
      created: false,
      reason: currentGenerationAttempt?.status === EmailLogStatus.PENDING
        ? "Current booking reminder is already pending."
        : "Booking reminder already has an attempt in the current communication generation.",
    };
  }

  const currentPendingReminder = pendingReminders.find((reminder) => (
    reminder.status === EmailLogStatus.PENDING
    &&
    reminder.processingStartedAt === null
    && reminder.deliverySnapshot === null
    && reminder.deliveryFirstAttemptAt === null
    && reminder.attemptCount === 0
    && isCurrentReminderPayload(reminder.payload, booking, reminder.recipientEmail)
  ));
  const reusablePendingReminder = options.existingPendingReminderId
    ? pendingReminders.find((reminder) => (
        reminder.id === options.existingPendingReminderId
        && reminder.status === EmailLogStatus.PENDING
        && reminder.processingStartedAt === null
        && reminder.deliverySnapshot === null
        && reminder.deliveryFirstAttemptAt === null
        && reminder.attemptCount === 0
      ))
    : currentPendingReminder;

  if (
    currentPendingReminder
    && currentPendingReminder.communicationGeneration === booking.communicationGeneration
    && (
      !options.existingPendingReminderId
      || currentPendingReminder.id !== options.existingPendingReminderId
    )
  ) {
    return {
      created: false,
      reason: "Current booking reminder is already pending.",
    };
  }

  if (currentPendingReminder && !options.existingPendingReminderId) {
    // A same-term reschedule can invalidate the generation without changing
    // the reminder payload. Reuse the unclaimed outbox row, but move it to the
    // new authoritative generation instead of creating a duplicate.
    await tx.emailLog.update({
      where: { id: currentPendingReminder.id },
      data: {
        communicationGeneration: booking.communicationGeneration,
        recipientEmail: booking.clientEmailSnapshot.trim(),
        nextAttemptAt: now,
        errorMessage: null,
      },
    });

    return {
      created: false,
      reason: "Current booking reminder is already pending.",
    };
  }

  const manageToken = buildBookingActionToken();
  const cancellationToken = buildBookingActionToken();
  const manageReservationUrl = buildBookingManagementUrl(manageToken.rawToken);
  const cancellationUrl = buildBookingCancellationUrl(cancellationToken.rawToken);
  const reminderPayload = {
    bookingId: booking.id,
    serviceId: booking.serviceId,
    serviceName: booking.serviceNameSnapshot,
    clientName: booking.clientNameSnapshot,
    scheduledStartsAt: booking.scheduledStartsAt.toISOString(),
    scheduledEndsAt: booking.scheduledEndsAt.toISOString(),
    communicationGeneration: booking.communicationGeneration,
    manageReservationUrl,
    cancellationUrl,
  };

  const manageActionToken = await tx.bookingActionToken.create({
    data: {
      bookingId: booking.id,
      type: BookingActionTokenType.RESCHEDULE,
      tokenHash: manageToken.tokenHash,
      expiresAt: buildBookingSelfServiceActionExpiry(booking.scheduledStartsAt),
      lastSentAt: now,
    },
    select: {
      id: true,
    },
  });

  await tx.bookingActionToken.create({
    data: {
      bookingId: booking.id,
      type: BookingActionTokenType.CANCEL,
      tokenHash: cancellationToken.tokenHash,
      expiresAt: buildBookingSelfServiceActionExpiry(booking.scheduledStartsAt),
      lastSentAt: now,
    },
  });

  const emailLogData = {
    bookingId: booking.id,
    clientId: booking.clientId,
    actionTokenId: manageActionToken.id,
    type: EmailLogType.BOOKING_REMINDER,
    audience: EmailAudience.CLIENT,
    status: env.EMAIL_DELIVERY_MODE === "background" ? EmailLogStatus.PENDING : EmailLogStatus.SENT,
    attemptCount: env.EMAIL_DELIVERY_MODE === "background" ? 0 : 1,
    nextAttemptAt: now,
    processingStartedAt: null,
    processingToken: null,
    recipientEmail: booking.clientEmailSnapshot.trim(),
    subject: "Zítra se na vás těšíme v PP Studiu",
    templateKey: "booking-reminder-24h-v1",
    communicationGeneration: booking.communicationGeneration,
    payload: env.EMAIL_DELIVERY_MODE === "background"
      ? reminderPayload
      : scrubSensitiveEmailPayload(reminderPayload),
    provider: env.EMAIL_DELIVERY_MODE === "background" ? null : "log",
    sentAt: env.EMAIL_DELIVERY_MODE === "background" ? null : now,
    errorMessage: null,
  };

  if (options.existingPendingReminderId && reusablePendingReminder?.id === options.existingPendingReminderId) {
    await tx.emailLog.update({
      where: { id: options.existingPendingReminderId },
      data: emailLogData,
    });
  } else {
    await tx.emailLog.create({ data: emailLogData });
  }

  await tx.booking.update({
    where: {
      id: booking.id,
    },
    data: env.EMAIL_DELIVERY_MODE === "log"
      ? {
          reminder24hQueuedAt: now,
          reminder24hSentAt: now,
        }
      : {
          reminder24hQueuedAt: now,
        },
  });

  return {
    created: true,
  };
}

export async function enqueueBookingReminder24hJobs(
  now = new Date(),
): Promise<EnqueueBookingReminder24hResult> {
  const candidates = await getBookingsFor24hReminder(now);
  const result: EnqueueBookingReminder24hResult = {
    foundBookings: candidates.length,
    enqueued: 0,
    failed: 0,
  };
  const visitedBookingIds = new Set<string>();
  let iterations = 0;

  while (iterations < Math.min(result.foundBookings, BOOKING_REMINDER_24H_MAX_ITERATIONS)) {
    let claimedBookingId: string | null = null;

    try {
      const enqueueResult = await prisma.$transaction(async (tx) => {
        const booking = await claimNextBookingFor24hReminder(tx, now, Array.from(visitedBookingIds));

        if (!booking) {
          return null;
        }

        claimedBookingId = booking.id;

        const job = await enqueueBookingReminder24hForBooking(tx, booking, now);

        return { bookingId: booking.id, created: job.created };
      });

      if (!enqueueResult) {
        break;
      }

      visitedBookingIds.add(enqueueResult.bookingId);
      iterations += 1;
      if (enqueueResult.created) {
        result.enqueued += 1;
      }
    } catch (error) {
      result.failed += 1;
      iterations += 1;

      if (claimedBookingId) {
        visitedBookingIds.add(claimedBookingId);
      }

      console.error("Booking reminder 24h enqueue failed", { bookingId: claimedBookingId, ...getSafeErrorLogFields(error) });

      await sendOwnerPushover({
        type: "REMINDER_FAILED",
        title: "PP Studio - chyba reminderu",
        message: "Nepodarilo se zalozit 24h reminder do emailove fronty.",
        url: claimedBookingId ? `${env.NEXT_PUBLIC_APP_URL}/admin/rezervace/${claimedBookingId}` : undefined,
        priority: 1,
        context: {
          contextId: claimedBookingId ?? `reminder-scan-${now.toISOString()}`,
          bookingId: claimedBookingId,
        },
      });
    }
  }

  return result;
}

export async function markBookingReminder24hSent(
  bookingId: string,
  sentAt: Date,
  identity: {
    communicationGeneration: number;
    recipientEmail: string;
    deliveryLeaseToken: string;
  },
) {
  return prisma.booking.updateMany({
    where: {
      id: bookingId,
      communicationGeneration: identity.communicationGeneration,
      clientEmailSnapshot: identity.recipientEmail,
      clientDeliveryLeaseToken: identity.deliveryLeaseToken,
      clientDeliveryLeaseExpiresAt: { gt: sentAt },
      reminder24hSentAt: null,
    },
    data: {
      reminder24hQueuedAt: sentAt,
      reminder24hSentAt: sentAt,
    },
  });
}

export type BookingReminderDeliveryPreflight = {
  shouldSend: boolean;
  reason?: string;
};

export function evaluateBookingReminderDelivery({
  bookingStatus,
  reminder24hSentAt,
  scheduledStartsAt,
  ignoreAlreadySent = false,
  now = new Date(),
}: {
  bookingStatus: BookingStatus | null;
  reminder24hSentAt: Date | null;
  scheduledStartsAt: Date | null;
  /** Explicitní resend smí obejít pouze deduplikaci již odeslaného reminderu. */
  ignoreAlreadySent?: boolean;
  now?: Date;
}): BookingReminderDeliveryPreflight {
  if (bookingStatus !== BookingStatus.CONFIRMED) {
    return {
      shouldSend: false,
      reason: "Booking is no longer confirmed.",
    };
  }

  if (reminder24hSentAt && !ignoreAlreadySent) {
    return {
      shouldSend: false,
      reason: "Booking reminder was already marked as sent.",
    };
  }

  if (!scheduledStartsAt) {
    return {
      shouldSend: false,
      reason: "Booking is missing scheduled start time.",
    };
  }

  if (scheduledStartsAt <= now) {
    return {
      shouldSend: false,
      reason: "Booking already started.",
    };
  }

  const latestAllowedStart = new Date(
    now.getTime() + BOOKING_REMINDER_24H_WINDOW_END_HOURS * 60 * 60 * 1000,
  );

  if (scheduledStartsAt > latestAllowedStart) {
    return {
      shouldSend: false,
      reason: "Booking moved outside the reminder window.",
    };
  }

  return {
    shouldSend: true,
  };
}
