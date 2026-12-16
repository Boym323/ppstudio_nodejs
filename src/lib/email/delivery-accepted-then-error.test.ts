import assert from "node:assert/strict";
import test from "node:test";

import { EmailAudience, EmailLogStatus, EmailLogType } from "@/generated/prisma/browser";

process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";

test("výpadek DB po přijetí Resend zachová snapshot a opakování používá stejný idempotency klíč", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2030-01-01T10:00:00.000Z") });
  const requests: unknown[] = [];
  let brandingVersion = "first-brand";
  let databaseUnavailable = false;
  const updates: unknown[] = [];
  const log = {
    id: "email-log-accepted-then-error",
    status: EmailLogStatus.PENDING,
    attemptCount: 1,
    recipientEmail: "client@example.com",
    subject: "Rezervace",
    templateKey: "test-template",
    payload: null,
    processingStartedAt: new Date(),
    processingToken: "first-claim",
    type: EmailLogType.GENERIC,
    audience: EmailAudience.EXTERNAL,
    bookingId: null,
    communicationGeneration: 1,
    deliverySnapshot: null as unknown,
    deliveryTransport: null as string | null,
    deliveryFirstAttemptAt: null as Date | null,
  };
  const update = async (args: { data: Record<string, unknown> }) => {
    if (databaseUnavailable) throw new Error("synthetic database outage");
    updates.push(args);
    for (const [key, value] of Object.entries(args.data)) {
      if (value !== undefined) (log as unknown as Record<string, unknown>)[key] = value;
    }
    return { count: 1 };
  };
  const db = {
    emailLog: { findUnique: async () => log, updateMany: update },
    booking: { findUnique: async () => null },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => {
      if (databaseUnavailable) throw new Error("synthetic database outage");
      return callback({ emailLog: { updateMany: update } });
    },
  };
  t.mock.module("@/lib/prisma", { exports: { prisma: db } });
  t.mock.module("@/lib/email/templates", { exports: {
    renderEmailTemplate: async () => ({
      subject: `${brandingVersion} subject`,
      text: `${brandingVersion} text ${new Date().toISOString()}`,
      html: `<p>${brandingVersion}</p>`,
      attachments: [
        { filename: "booking.ics", content: Buffer.from(`${brandingVersion} calendar ${new Date().toISOString()}`), contentType: "text/calendar" },
        { filename: "voucher.pdf", content: Buffer.from(`${brandingVersion} pdf`), contentType: "application/pdf" },
      ],
    }),
  } });
  t.mock.module("@/lib/email/provider", { exports: {
    getConfiguredEmailTransport: () => "resend",
    resolveEmailEnvelope: async () => ({ from: `PP Studio ${brandingVersion} <studio@example.com>`, replyTo: null }),
  } });
  t.mock.module("@/lib/email/retry", { exports: {
    getEmailDeliveryRetryDelayMs: () => 1000,
    getMaxEmailDeliveryAttempts: () => 3,
  } });
  t.mock.module("@/lib/email/resend-webhooks", { exports: {
    reconcileUnmatchedResendWebhookEvents: async () => ({ reconciled: 0 }),
  } });
  t.mock.module("@/lib/notifications/pushover-core", { exports: {
    sendOwnerEmailFailurePushover: async () => undefined,
  } });
  t.mock.method(console, "error", () => undefined);

  const { deliverEmailLog } = await import("./delivery");
  await assert.rejects(() => deliverEmailLog(log.id, "first-claim", {
    sendEmail: async (request) => {
      requests.push(request);
      databaseUnavailable = true;
      return { provider: "resend", messageId: "resend-accepted" };
    },
  }), /synthetic database outage/);
  databaseUnavailable = false;
  t.mock.timers.setTime(new Date("2030-01-01T11:00:00.000Z").getTime());
  brandingVersion = "changed-brand-after-outage";
  assert.equal(log.status, EmailLogStatus.PENDING);
  assert.ok(log.deliverySnapshot);

  log.processingToken = "second-claim";
  log.processingStartedAt = new Date();
  const second = await deliverEmailLog(log.id, "second-claim", {
    sendEmail: async (request) => {
      requests.push(request);
      return { provider: "resend", messageId: "resend-accepted" };
    },
  });

  assert.deepEqual(second, { status: "sent" });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal((requests[0] as { idempotencyKey: string }).idempotencyKey, `email-log/${log.id}`);
  assert.deepEqual((requests[0] as { attachments: Array<{ filename: string }> }).attachments.map((item) => item.filename), ["booking.ics", "voucher.pdf"]);
  assert.equal((requests[0] as { from: string }).from, "PP Studio first-brand <studio@example.com>");
  assert.match((requests[0] as { text: string }).text, /first-brand/);
  assert.match((requests[0] as { text: string }).text, /2030-01-01T10:00:00\.000Z/);
  assert.equal(String((requests[0] as { attachments: Array<{ content: Buffer }> }).attachments[0]?.content), "first-brand calendar 2030-01-01T10:00:00.000Z");
});
