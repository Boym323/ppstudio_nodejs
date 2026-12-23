import { AdminRole, BookingStatus } from "@/generated/prisma/browser";

import { env } from "@/config/env";
import { formatBookingCalendarDate, formatBookingTimeRange } from "@/features/booking/lib/booking-format";
import { prisma } from "@/lib/prisma";
import { getSafeErrorLogFields } from "@/lib/logging/safe-error";
import {
  claimPushoverNotificationCooldown,
  getBookingEmailCooldownKey,
  PUBLIC_BOOKING_RATE_LIMIT_COOLDOWN_MS,
  PUBLIC_BOOKING_RATE_LIMIT_NOTIFICATION_TYPE,
} from "@/lib/notifications/pushover-cooldown";

export type PushoverEventType =
  | "NEW_BOOKING"
  | "BOOKING_PENDING"
  | "BOOKING_CONFIRMED"
  | "BOOKING_CANCELLED"
  | "BOOKING_RESCHEDULED"
  | "EMAIL_FAILED"
  | "REMINDER_FAILED"
  | "SYSTEM_ERROR"
  | "PUBLIC_BOOKING_RATE_LIMITED";

export type OwnerPushoverInput = {
  type: PushoverEventType;
  title: string;
  message: string;
  url?: string;
  priority?: -2 | -1 | 0 | 1 | 2;
  context?: Record<string, string | number | boolean | null>;
};

export type DirectOwnerPushoverResult =
  | { status: "sent" }
  | { status: "disabled" }
  | { status: "missing-config" }
  | { status: "missing-user-key" }
  | { status: "not-owner" }
  | { status: "failed"; message: string };

export type OwnerSystemErrorPushoverInput = {
  title: string;
  message: string;
  url?: string;
  priority?: -2 | -1 | 0 | 1 | 2;
  context?: Record<string, string | number | boolean | null>;
  error?: unknown;
};

type BookingPushoverEventType =
  | "NEW_BOOKING"
  | "BOOKING_PENDING"
  | "BOOKING_CONFIRMED"
  | "BOOKING_CANCELLED"
  | "BOOKING_RESCHEDULED";

const PUSHOVER_ENDPOINT = "https://api.pushover.net/1/messages.json";
const PUSHOVER_REQUEST_TIMEOUT_MS = 3_000;
const RATE_LIMIT_WINDOW_MS = 30 * 1000;
// Sekundární ochrana proti krátkým duplicitám v jednom procesu. Idempotence
// provider webhooků je perzistentně v databázi, takže tato mapa není autorita.
const recentEvents = new Map<string, number>();
const pendingEvents = new Set<string>();

function isPushoverBlockedInTestRuntime() {
  return process.env.NODE_ENV === "test"
    || process.env.NODE_TEST_CONTEXT !== undefined
    || process.execArgv.includes("--test")
    || process.argv.includes("--test");
}

function isPushoverGloballyEnabled() {
  return !isPushoverBlockedInTestRuntime() && env.PUSHOVER_ENABLED === "true";
}

function hasPushoverAppToken() {
  return Boolean(env.PUSHOVER_APP_TOKEN?.trim());
}

function getContextId(context?: OwnerPushoverInput["context"]) {
  if (!context) {
    return null;
  }

  const value = context.bookingId ?? context.contextId ?? context.emailLogId;

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return null;
}

async function dispatchOnce(recipientId: string, userKey: string, input: OwnerPushoverInput) {
  const contextId = getContextId(input.context);
  const key = contextId ? `${recipientId}:${input.type}:${contextId}` : null;
  const now = Date.now();
  for (const [eventKey, sentAt] of recentEvents) {
    if (now - sentAt >= RATE_LIMIT_WINDOW_MS) recentEvents.delete(eventKey);
  }
  if (key && (pendingEvents.has(key) || recentEvents.has(key))) return;
  if (key) pendingEvents.add(key);
  try {
    await postPushoverMessage({ userKey, input });
    if (key) recentEvents.set(key, Date.now());
  } finally {
    if (key) pendingEvents.delete(key);
  }
}

function isEventEnabled(
  type: PushoverEventType,
  settings: {
    notifyNewBooking: boolean;
    notifyBookingPending: boolean;
    notifyBookingConfirmed: boolean;
    notifyBookingCancelled: boolean;
    notifyBookingRescheduled: boolean;
    notifyEmailFailed: boolean;
    notifyReminderFailed: boolean;
    notifySystemErrors: boolean;
  },
) {
  switch (type) {
    case "NEW_BOOKING":
      return settings.notifyNewBooking;
    case "BOOKING_PENDING":
      return settings.notifyBookingPending;
    case "BOOKING_CONFIRMED":
      return settings.notifyBookingConfirmed;
    case "BOOKING_CANCELLED":
      return settings.notifyBookingCancelled;
    case "BOOKING_RESCHEDULED":
      return settings.notifyBookingRescheduled;
    case "EMAIL_FAILED":
      return settings.notifyEmailFailed;
    case "REMINDER_FAILED":
      return settings.notifyReminderFailed;
    case "SYSTEM_ERROR":
      return settings.notifySystemErrors;
    case "PUBLIC_BOOKING_RATE_LIMITED":
      return settings.notifySystemErrors;
  }
}

async function postPushoverMessage({
  userKey,
  input,
}: {
  userKey: string;
  input: OwnerPushoverInput;
}) {
  const payload = new URLSearchParams({
    token: env.PUSHOVER_APP_TOKEN ?? "",
    user: userKey,
    title: input.title,
    message: input.message,
    priority: String(input.priority ?? 0),
  });

  if (input.url) {
    payload.set("url", input.url);
  }

  const response = await fetch(PUSHOVER_ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
    },
    body: payload,
    signal: AbortSignal.timeout(PUSHOVER_REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const responseText = await response.text().catch(() => "");
    throw new Error(`Pushover API responded with ${response.status}: ${responseText.slice(0, 300)}`);
  }
}

export async function sendOwnerPushover(input: OwnerPushoverInput): Promise<void> {
  try {
    if (!isPushoverGloballyEnabled() || !hasPushoverAppToken()) {
      return;
    }

    const owners = await prisma.adminUser.findMany({
      where: {
        role: AdminRole.OWNER,
        isActive: true,
        notificationSettings: {
          is: {
            pushoverEnabled: true,
          },
        },
      },
      select: {
        id: true,
        notificationSettings: {
          select: {
            pushoverUserKey: true,
            notifyNewBooking: true,
            notifyBookingPending: true,
            notifyBookingConfirmed: true,
            notifyBookingCancelled: true,
            notifyBookingRescheduled: true,
            notifyEmailFailed: true,
            notifyReminderFailed: true,
            notifySystemErrors: true,
          },
        },
      },
    }).catch(async (error: unknown) => {
      if (input.type === "SYSTEM_ERROR" && env.PUSHOVER_EMERGENCY_USER_KEY?.trim()) {
        console.error("Pushover recipient lookup failed; using emergency recipient", getSafeErrorLogFields(error));
        await dispatchOnce("emergency", env.PUSHOVER_EMERGENCY_USER_KEY.trim(), input);
        return [];
      }
      throw error;
    });

    await Promise.allSettled(
      owners.map(async (owner) => {
        const settings = owner.notificationSettings;

        if (!settings?.pushoverUserKey?.trim() || !isEventEnabled(input.type, settings)) {
          return;
        }

        await dispatchOnce(owner.id, settings.pushoverUserKey.trim(), input);
      }),
    ).then((results) => {
      results.forEach((result) => {
        if (result.status === "rejected") {
          console.error("Owner Pushover notification failed", {
            type: input.type,
            context: input.context,
            ...getSafeErrorLogFields(result.reason),
          });
        }
      });
    });
  } catch (error) {
    console.error("Owner Pushover notification flow failed", {
      type: input.type,
      ...input.context,
      ...getSafeErrorLogFields(error),
    });
  }
}

export async function sendDirectOwnerPushover(
  userId: string,
  input: OwnerPushoverInput,
): Promise<DirectOwnerPushoverResult> {
  if (!isPushoverGloballyEnabled()) {
    return { status: "disabled" };
  }

  if (!hasPushoverAppToken()) {
    return { status: "missing-config" };
  }

  const owner = await prisma.adminUser.findUnique({
    where: {
      id: userId,
    },
    select: {
      role: true,
      isActive: true,
      notificationSettings: {
        select: {
          pushoverUserKey: true,
        },
      },
    },
  });

  if (!owner || !owner.isActive || owner.role !== AdminRole.OWNER) {
    return { status: "not-owner" };
  }

  const userKey = owner.notificationSettings?.pushoverUserKey?.trim();

  if (!userKey) {
    return { status: "missing-user-key" };
  }

  try {
    await postPushoverMessage({
      userKey,
      input,
    });

    return { status: "sent" };
  } catch (error) {
    console.error("Direct owner Pushover notification failed", {
      userId,
      type: input.type,
      ...getSafeErrorLogFields(error),
    });

    return {
      status: "failed",
      message: "Odeslání Pushover testu se nepodařilo.",
    };
  }
}

function buildAdminBookingUrl(bookingId: string) {
  return `${env.NEXT_PUBLIC_APP_URL}/admin/rezervace/${bookingId}`;
}

export async function sendOwnerSystemErrorPushover(input: OwnerSystemErrorPushoverInput) {
  if (input.error !== undefined) {
    console.error("Owner system error diagnostic", { context: input.context, ...getSafeErrorLogFields(input.error) });
  }
  await sendOwnerPushover({
    type: "SYSTEM_ERROR",
    title: input.title,
    message: input.message,
    url: input.url,
    priority: input.priority ?? 1,
    context: input.context,
  });
}

export function buildOwnerPublicBookingRateLimitPushover(input: {
  sourceKey: string;
  sourceKind: "ip" | "email";
  ipAttempts?: number;
  emailFailures?: number;
}): OwnerPushoverInput {
  const diagnostics = [
    input.ipAttempts !== undefined ? `Pokusy v okně: ${input.ipAttempts}` : null,
    input.emailFailures !== undefined ? `Selhání e-mailového limitu: ${input.emailFailures}` : null,
  ].filter((line): line is string => line !== null);

  return {
    type: "PUBLIC_BOOKING_RATE_LIMITED",
    title: "PP Studio – rate limit rezervací",
    message: [
      "Veřejný rezervační formulář zablokoval zvýšený počet požadavků z jednoho zdroje.",
      input.sourceKind === "ip" ? "Zdroj: IP limit" : "Zdroj: e-mailový limit",
      `Ochrana: ${input.sourceKind === "ip" ? "IP rate limit" : "e-mail rate limit"}`,
      ...diagnostics,
      "Další stejné upozornění bude potlačeno 10 minut.",
    ].join("\n"),
    priority: 0,
    context: {
      sourceKind: input.sourceKind,
      ipAttempts: input.ipAttempts ?? null,
      emailFailures: input.emailFailures ?? null,
    },
  };
}

export type PublicBookingRateLimitPushoverDependencies = {
  isConfigured?: () => boolean;
  claimCooldown?: typeof claimPushoverNotificationCooldown;
  sendPushover?: (input: OwnerPushoverInput) => Promise<void>;
};

export async function sendOwnerPublicBookingRateLimitPushover(
  input: {
    sourceKey: string;
    sourceKind: "ip" | "email";
    ipAttempts?: number;
    emailFailures?: number;
    now?: Date;
  },
  dependencies: PublicBookingRateLimitPushoverDependencies = {},
) {
  try {
    const isConfigured = dependencies.isConfigured ?? (() => isPushoverGloballyEnabled() && hasPushoverAppToken());

    if (!isConfigured()) {
      return;
    }

    const claimCooldown = dependencies.claimCooldown ?? claimPushoverNotificationCooldown;
    const claimed = await claimCooldown({
      eventType: PUBLIC_BOOKING_RATE_LIMIT_NOTIFICATION_TYPE,
      sourceKey: input.sourceKind === "ip" ? "ip-rate-limit" : getBookingEmailCooldownKey(input.sourceKey),
      cooldownMs: PUBLIC_BOOKING_RATE_LIMIT_COOLDOWN_MS,
      now: input.now,
    });

    if (!claimed) {
      return;
    }

    const sendPushover = dependencies.sendPushover ?? sendOwnerPushover;
    await sendPushover(buildOwnerPublicBookingRateLimitPushover(input));
  } catch (error) {
    console.error("Owner public booking rate-limit Pushover notification failed", getSafeErrorLogFields(error));
  }
}

function getBookingTitle(type: BookingPushoverEventType) {
  switch (type) {
    case "NEW_BOOKING":
      return "PP Studio - nova rezervace";
    case "BOOKING_PENDING":
      return "PP Studio - rezervace ceka na potvrzeni";
    case "BOOKING_CONFIRMED":
      return "PP Studio - rezervace potvrzena";
    case "BOOKING_CANCELLED":
      return "PP Studio - rezervace zrusena";
    case "BOOKING_RESCHEDULED":
      return "PP Studio - termin presunut";
  }
}

function getClientRelationshipLabel(previousBookingCount: number) {
  return previousBookingCount > 0 ? "Vracejici se klientka" : "Nova klientka";
}

export async function sendOwnerBookingPushover(input: {
  type: BookingPushoverEventType;
  bookingId: string;
  sourceLabel?: string;
  previousStartsAt?: Date;
  previousEndsAt?: Date;
}) {
  try {
    if (!isPushoverGloballyEnabled() || !hasPushoverAppToken()) {
      return;
    }

    const booking = await prisma.booking.findUnique({
      where: {
        id: input.bookingId,
      },
      select: {
        id: true,
        serviceNameSnapshot: true,
        scheduledStartsAt: true,
        scheduledEndsAt: true,
        source: true,
        clientId: true,
      },
    });

    if (!booking) {
      return;
    }

    const currentTerm = `${formatBookingCalendarDate(booking.scheduledStartsAt)}, ${formatBookingTimeRange(
      booking.scheduledStartsAt,
      booking.scheduledEndsAt,
    )}`;
    const source = input.sourceLabel ?? booking.source;
    const clientRelationship = input.type === "NEW_BOOKING"
      ? getClientRelationshipLabel(
          await prisma.booking.count({
            where: {
              clientId: booking.clientId,
              status: BookingStatus.COMPLETED,
              scheduledEndsAt: { lt: booking.scheduledStartsAt },
              id: {
                not: booking.id,
              },
            },
          }),
        )
      : null;
    const message =
      input.type === "BOOKING_RESCHEDULED" && input.previousStartsAt && input.previousEndsAt
        ? `${booking.serviceNameSnapshot}\nPuvodne: ${formatBookingCalendarDate(input.previousStartsAt)}, ${formatBookingTimeRange(
            input.previousStartsAt,
            input.previousEndsAt,
          )}\nNove: ${currentTerm}`
        : `${booking.serviceNameSnapshot}\n${currentTerm}\nZdroj: ${source}${
            clientRelationship ? `\nKlientka: ${clientRelationship}` : ""
          }`;

    await sendOwnerPushover({
      type: input.type,
      title: getBookingTitle(input.type),
      message,
      url: buildAdminBookingUrl(booking.id),
      priority: 0,
      context: {
        bookingId: booking.id,
      },
    });
  } catch (error) {
    console.error("Owner booking Pushover notification failed", {
      bookingId: input.bookingId,
      type: input.type,
      ...getSafeErrorLogFields(error),
    });
  }
}

type OwnerEmailFailurePushoverInput = {
  emailLogId: string;
  bookingId?: string | null;
  emailType: string;
  isReminder: boolean;
  failureKind: "transport" | "provider-delivery";
};

function getProviderDeliveryIssueMessage(emailType: string) {
  switch (emailType) {
    case "email.bounced":
      return "E-mail byl odeslán, ale následně se jej nepodařilo doručit příjemci.";
    case "email.complained":
      return "E-mail byl odeslán a příjemce jej následně označil jako spam.";
    case "email.failed":
      return "E-mail byl odeslán, ale provider následně hlásil selhání doručení.";
    case "email.suppressed":
      return "E-mail byl providerem potlačen před doručením příjemci.";
    default:
      return "E-mail byl odeslán, ale provider následně hlásil problém s doručením.";
  }
}

export function buildOwnerEmailFailurePushover(input: OwnerEmailFailurePushoverInput): OwnerPushoverInput {
  const type = input.isReminder ? "REMINDER_FAILED" : "EMAIL_FAILED";
  const isProviderBounce = input.failureKind === "provider-delivery" && input.emailType === "email.bounced";
  const title = input.isReminder
    ? "PP Studio - chyba reminderu"
    : isProviderBounce
      ? "PP Studio - e-mail nedoručen"
      : "PP Studio - chyba emailu";
  const message = input.failureKind === "provider-delivery"
    ? getProviderDeliveryIssueMessage(input.emailType)
    : "E-mail se nepodařilo odeslat ani po vyčerpání opakovaných pokusů.";

  return {
    type,
    title,
    message: `${message}\nTyp: ${input.emailType}`,
    url: input.bookingId ? buildAdminBookingUrl(input.bookingId) : `${env.NEXT_PUBLIC_APP_URL}/admin/email-logy/${input.emailLogId}`,
    priority: 1,
    context: {
      contextId: `${input.emailLogId}:${input.failureKind}:${input.emailType}`,
      emailLogId: input.emailLogId,
    },
  };
}

export async function sendOwnerEmailFailurePushover(input: OwnerEmailFailurePushoverInput) {
  await sendOwnerPushover(buildOwnerEmailFailurePushover(input));
}
