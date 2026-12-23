import { EmailLogType } from "@/generated/prisma/browser";

import { prisma } from "@/lib/prisma";
import { getUnresolvedEmailDeliveryIncidentRootWhere } from "@/lib/email/incidents";

type ResendWebhookHeaders = {
  id: string;
  timestamp: string;
  signature: string;
};

type ResendWebhookEvent = {
  type: string;
  created_at: string;
  data?: {
    email_id?: string;
  };
};

type ResendWebhookApplyInput = {
  event: ResendWebhookEvent;
  providerEventId: string;
  notifyDeliveryIssue?: (input: {
    emailLogId: string;
    bookingId: string | null;
    emailType: string;
    isReminder: boolean;
  }) => Promise<void>;
};

type DeliveryIssue = { emailLogId: string; bookingId: string | null; eventType: string; isReminder: boolean };
type WebhookTransaction = Pick<typeof prisma, "emailLog" | "emailProviderWebhookEvent" | "bookingStatusHistory" | "$executeRaw">;

const EMAIL_EVENT_TYPES = new Set([
  "email.sent",
  "email.delivered",
  "email.delivery_delayed",
  "email.opened",
  "email.clicked",
  "email.bounced",
  "email.complained",
  "email.failed",
  "email.suppressed",
]);

async function lockResendMessage(tx: WebhookTransaction, providerMessageId: string | null) {
  if (!providerMessageId) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${providerMessageId}, 0))`;
}

/** Doručené potvrzení po sloučení nahrazuje pouze výslovně uvedené původní zprávy téže rezervace. */
async function resolveMergedBookingIncidents(
  tx: WebhookTransaction,
  bookingId: string,
  eventLogId: string,
  eventRootId: string,
  eventType: string,
) {
  const history = await tx.bookingStatusHistory.findMany({
    where: { bookingId, metadata: { path: ["source"], equals: "admin-client-merge-v1" } },
    select: { metadata: true },
  });
  let resolved = 0;
  let closed = 0;
  for (const item of history) {
    const metadata = item.metadata;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) continue;
    const replacementId = metadata.mergeReplacementEmailId;
    const roots = metadata.mergeSupersededRootIds;
    if (typeof replacementId !== "string" || !Array.isArray(roots)) continue;
    const rootIds = roots.filter((id): id is string => typeof id === "string");
    if (eventType === "email.delivered" ? replacementId !== eventRootId : !rootIds.includes(eventRootId)) continue;
    // U doručení ověřujeme konkrétní zprávu; u pozdního selhání původní
    // zprávy hledáme úspěšné doručení v řetězci náhradního potvrzení.
    const replacement = await tx.emailLog.findFirst({
      where: {
        bookingId,
        OR: [{ id: replacementId }, { resendRootId: replacementId }],
        ...(eventType === "email.delivered" ? { id: eventLogId } : {}),
        trackingDeliveredAt: { not: null },
        trackingBouncedAt: null,
        trackingFailedAt: null,
        trackingSuppressedAt: null,
      },
      select: { id: true },
      orderBy: [{ trackingDeliveredAt: "desc" }, { id: "desc" }],
    });
    if (!replacement) continue;
    // Náhradní potvrzení mohlo incident uzavřít už před příchodem tohoto
    // opožděného webhooku. V takovém případě je třeba potlačit pouze nové
    // upozornění, nikoli znovu měnit auditní stav.
    closed += 1;
    const matchingRoots = eventType === "email.delivered" ? rootIds : [eventRootId];
    if (matchingRoots.length === 0) continue;
    const updated = await tx.emailLog.updateMany({
      where: { AND: [{ id: { in: matchingRoots }, bookingId }, getUnresolvedEmailDeliveryIncidentRootWhere()] },
      data: {
        incidentResolvedAt: new Date(),
        incidentResolvedByEmailLogId: replacement.id,
        incidentResolutionKind: "DELIVERED_RESEND",
      },
    });
    resolved += updated.count;
  }
  return { resolved, closed };
}

export async function verifyResendWebhookPayload(input: {
  payload: Buffer;
  headers: ResendWebhookHeaders;
  webhookSecret: string;
}) {
  const { Webhook } = await import("svix");
  const webhook = new Webhook(input.webhookSecret);

  webhook.verify(input.payload, {
    "svix-id": input.headers.id,
    "svix-timestamp": input.headers.timestamp,
    "svix-signature": input.headers.signature,
  });

  return JSON.parse(input.payload.toString("utf8")) as ResendWebhookEvent;
}

function parseEventDate(value: string | null | undefined) {
  if (!value) {
    return null;
  }

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
}

export function deriveTrackingState(input: {
  trackingLastEvent?: string | null;
  trackingClickedAt: Date | null;
  trackingOpenedAt: Date | null;
  trackingDeliveredAt: Date | null;
  trackingBouncedAt: Date | null;
  trackingComplainedAt: Date | null;
  trackingFailedAt: Date | null;
  trackingSuppressedAt: Date | null;
}) {
  if (input.trackingSuppressedAt) {
    return {
      value: "failed",
      label: "Nedoručeno - blokováno (suppressed)",
    } as const;
  }

  if (input.trackingBouncedAt) {
    return {
      value: "failed",
      label: "Nedoručeno - odmítnuto cílovým serverem (bounce)",
    } as const;
  }

  if (input.trackingFailedAt) {
    return {
      value: "failed",
      label: "Nedoručeno - odeslání selhalo",
    } as const;
  }

  if (input.trackingComplainedAt) {
    return {
      value: "retry",
      label: "Nahlášeno jako spam",
    } as const;
  }

  if (input.trackingClickedAt) {
    return {
      value: "sent",
      label: "Doručeno - kliknuto",
    } as const;
  }

  if (input.trackingOpenedAt) {
    return {
      value: "sent",
      label: "Doručeno - otevřeno",
    } as const;
  }

  if (input.trackingDeliveredAt) {
    return {
      value: "sent",
      label: "Doručeno",
    } as const;
  }

  if (input.trackingLastEvent === "email.delivery_delayed") {
    return {
      value: "retry",
      label: "Doručení zpožděno",
    } as const;
  }

  if (input.trackingLastEvent === "email.sent") {
    return {
      value: "processing",
      label: "Odesláno - čeká na doručení",
    } as const;
  }

  return {
    value: "pending",
    label: "Čeká na odeslání",
  } as const;
}

async function applyStoredResendWebhookEvent(tx: WebhookTransaction, input: {
  eventType: string;
  providerMessageId: string | null;
  providerEventAt: Date | null;
}) {
  const { eventType, providerMessageId: emailId } = input;
  if (!EMAIL_EVENT_TYPES.has(eventType) || !emailId) {
    return { matched: false, ignored: true, outcome: "IGNORED", deliveryIssue: null };
  }

  const trackedAt = input.providerEventAt ?? new Date();
  const emailLog = await tx.emailLog.findFirst({
    where: { providerMessageId: emailId },
    select: {
      id: true, type: true, bookingId: true, resendRootId: true, trackingLastEventAt: true,
      trackingDeliveredAt: true, trackingOpenedAt: true, trackingClickedAt: true,
      trackingBouncedAt: true, trackingComplainedAt: true, trackingFailedAt: true,
      trackingSuppressedAt: true,
    },
  });

  if (!emailLog) {
    return { matched: false, ignored: false, outcome: "UNMATCHED", deliveryIssue: null };
  }

  const relevantMergeEvent = ["email.delivered", "email.bounced", "email.failed", "email.suppressed"].includes(eventType);
  if (emailLog.bookingId && relevantMergeEvent) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`client-merge-booking:${emailLog.bookingId}`}, 0))`;
  }

  const update: Parameters<typeof tx.emailLog.update>[0]["data"] = {};
  let shouldNotifyDeliveryIssue = false;
  if (!emailLog.trackingLastEventAt || trackedAt >= emailLog.trackingLastEventAt) {
    update.trackingLastEvent = eventType;
    update.trackingLastEventAt = trackedAt;
  }
  if (eventType === "email.delivered" && !emailLog.trackingDeliveredAt) update.trackingDeliveredAt = trackedAt;
  if (eventType === "email.opened" && !emailLog.trackingOpenedAt) update.trackingOpenedAt = trackedAt;
  if (eventType === "email.clicked" && !emailLog.trackingClickedAt) update.trackingClickedAt = trackedAt;
  if (eventType === "email.bounced" && !emailLog.trackingBouncedAt) { update.trackingBouncedAt = trackedAt; shouldNotifyDeliveryIssue = true; }
  if (eventType === "email.complained" && !emailLog.trackingComplainedAt) { update.trackingComplainedAt = trackedAt; shouldNotifyDeliveryIssue = true; }
  if (eventType === "email.failed" && !emailLog.trackingFailedAt) { update.trackingFailedAt = trackedAt; shouldNotifyDeliveryIssue = true; }
  if (eventType === "email.suppressed" && !emailLog.trackingSuppressedAt) { update.trackingSuppressedAt = trackedAt; shouldNotifyDeliveryIssue = true; }

  await tx.emailLog.update({ where: { id: emailLog.id }, data: update });
  if (eventType === "email.delivered" && emailLog.resendRootId) {
    await tx.emailLog.updateMany({
      where: {
        AND: [
          { id: emailLog.resendRootId },
          getUnresolvedEmailDeliveryIncidentRootWhere(),
        ],
      },
      data: {
        incidentResolvedAt: trackedAt,
        incidentResolvedByEmailLogId: emailLog.id,
        incidentResolutionKind: "DELIVERED_RESEND",
      },
    });
  }

  if (emailLog.bookingId && relevantMergeEvent) {
    const mergeResolution = await resolveMergedBookingIncidents(tx, emailLog.bookingId, emailLog.id, emailLog.resendRootId ?? emailLog.id, eventType);
    if (mergeResolution.closed > 0 && eventType !== "email.delivered") shouldNotifyDeliveryIssue = false;
  }

  return {
    matched: true,
    ignored: false,
    outcome: "MATCHED",
    deliveryIssue: shouldNotifyDeliveryIssue
      ? { emailLogId: emailLog.id, bookingId: emailLog.bookingId, eventType, isReminder: emailLog.type === EmailLogType.BOOKING_REMINDER }
      : null,
  };
}

async function notifyDeliveryIssues(issues: DeliveryIssue[], notifyDeliveryIssue: ResendWebhookApplyInput["notifyDeliveryIssue"]) {
  for (const issue of issues) {
    try {
      if (notifyDeliveryIssue) {
        await notifyDeliveryIssue({ ...issue, emailType: issue.eventType });
      } else {
        const { sendOwnerEmailFailurePushover } = await import("@/lib/notifications/pushover-core");
        await sendOwnerEmailFailurePushover({
          emailLogId: issue.emailLogId, bookingId: issue.bookingId, emailType: issue.eventType,
          isReminder: issue.isReminder, failureKind: "provider-delivery",
        });
      }
    } catch (error) {
      console.error("Resend delivery issue Pushover notification failed", {
        emailLogId: issue.emailLogId,
        eventType: issue.eventType,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }
}

export async function applyResendWebhookEvent({ event, providerEventId, notifyDeliveryIssue }: ResendWebhookApplyInput) {
  const emailId = event.data?.email_id?.trim() || null;
  const providerEventAt = parseEventDate(event.created_at);
  const result = await prisma.$transaction(async (tx) => {
      await lockResendMessage(tx, emailId);
      const eventClaim = await tx.emailProviderWebhookEvent.createMany({
        data: {
          provider: "resend",
          providerEventId,
          eventType: event.type,
          providerMessageId: emailId,
          providerEventAt,
          processedAt: new Date(),
          outcome: "RECEIVED",
        },
        skipDuplicates: true,
      });

      if (eventClaim.count === 0) {
        return { matched: false, ignored: true, outcome: "DUPLICATE", deliveryIssue: null, duplicate: true };
      }

      const applied = await applyStoredResendWebhookEvent(tx, { eventType: event.type, providerMessageId: emailId, providerEventAt });

      await tx.emailProviderWebhookEvent.updateMany({
        where: { provider: "resend", providerEventId },
        data: { outcome: applied.outcome, processedAt: new Date() },
      });

      return { ...applied, duplicate: false };
    });

  if (result.deliveryIssue) await notifyDeliveryIssues([result.deliveryIssue], notifyDeliveryIssue);

  if (!result.duplicate && !result.matched && !result.ignored) {
    console.info("Resend webhook unmatched", { providerEventId, eventType: event.type, providerMessageId: emailId });
  }

  return result;
}

/** Zpracuje pouze dříve ověřené a uložené webhooky, které přišly před zápisem message ID. */
export async function reconcileUnmatchedResendWebhookEvents(providerMessageId: string, notifyDeliveryIssue?: ResendWebhookApplyInput["notifyDeliveryIssue"]) {
  const result = await prisma.$transaction(async (tx) => {
    await lockResendMessage(tx, providerMessageId);
    const events = await tx.emailProviderWebhookEvent.findMany({
      where: { provider: "resend", providerMessageId, outcome: "UNMATCHED" },
      select: { id: true },
    });
    const issues: DeliveryIssue[] = [];
    let reconciled = 0;

    for (const eventRef of events) {
      const claimed = await tx.emailProviderWebhookEvent.updateMany({
        where: { id: eventRef.id, outcome: "UNMATCHED" },
        data: { outcome: "RECONCILING", processedAt: new Date() },
      });
      if (claimed.count === 0) continue;
      const event = await tx.emailProviderWebhookEvent.findUniqueOrThrow({ where: { id: eventRef.id } });
      const applied = await applyStoredResendWebhookEvent(tx, event);
      await tx.emailProviderWebhookEvent.update({
        where: { id: event.id },
        data: { outcome: applied.matched ? "RECONCILED" : "UNMATCHED", processedAt: new Date() },
      });
      if (applied.matched) reconciled += 1;
      if (applied.deliveryIssue) issues.push(applied.deliveryIssue);
    }

    return { reconciled, candidates: events.length, issues };
  });

  if (result.issues.length > 0) await notifyDeliveryIssues(result.issues, notifyDeliveryIssue);
  console.info(result.candidates > 0 ? "Resend webhook reconciliation completed" : "Resend webhook reconciliation no match", { providerMessageId, eventCount: result.candidates });
  return { reconciled: result.reconciled, candidates: result.candidates };
}
