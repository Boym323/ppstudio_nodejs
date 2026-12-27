import assert from "node:assert/strict";
import test from "node:test";

import { EmailAudience, EmailLogStatus, EmailLogType } from "@/generated/prisma/browser";

process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";

test("SMTP bezpečně rozlišuje retry, definitivní odmítnutí a nejistý výsledek", async (t) => {
  const updates: Array<{ data: Record<string, unknown> }> = [];
  let disposition: "retryable" | "rejected" | "uncertain" = "retryable";
  const log = {
    id: "email-log-smtp-classification",
    status: EmailLogStatus.PENDING,
    attemptCount: 1,
    recipientEmail: "client@example.test",
    subject: "Frozen subject",
    templateKey: "synthetic-test",
    payload: null,
    processingStartedAt: new Date(),
    processingToken: "claim-smtp",
    type: EmailLogType.GENERIC,
    audience: EmailAudience.EXTERNAL,
    bookingId: null,
    communicationGeneration: 1,
    deliverySnapshot: {
      version: 1,
      to: "client@example.test",
      subject: "Frozen subject",
      html: "<p>Test</p>",
      text: "Test",
      from: "PP Studio <studio@example.test>",
      replyTo: null,
      attachments: [],
    },
    deliveryTransport: "smtp",
    deliveryFirstAttemptAt: null,
  };
  let firstAttemptAt: Date | null = null;
  let smtpCalls = 0;
  const db = {
    emailLog: {
      findUnique: async () => ({ ...log, deliveryFirstAttemptAt: firstAttemptAt }),
      updateMany: async (args: { data: Record<string, unknown> }) => {
        updates.push(args);
        const marker = args.data.deliveryFirstAttemptAt;
        if (marker === null || marker instanceof Date) firstAttemptAt = marker;
        return { count: 1 };
      },
    },
    booking: { findUnique: async () => null },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      emailLog: { updateMany: async () => ({ count: 1 }) },
    }),
  };
  t.mock.module("@/lib/prisma", { exports: { prisma: db } });
  t.mock.module("@/lib/email/templates", { exports: { renderEmailTemplate: async () => ({ subject: "unused", text: "unused", html: "unused" }) } });
  t.mock.module("@/lib/email/provider", { exports: {
    sendEmail: async () => { throw Object.assign(new Error("synthetic SMTP failure"), { smtpDisposition: disposition }); },
    getConfiguredEmailTransport: () => "smtp",
    resolveEmailEnvelope: async () => ({ from: "PP Studio <studio@example.test>", replyTo: null }),
  } });
  t.mock.module("@/lib/email/retry", { exports: {
    getEmailDeliveryRetryDelayMs: () => 1000,
    getMaxEmailDeliveryAttempts: () => 3,
  } });
  t.mock.module("@/lib/email/resend-webhooks", { exports: { reconcileUnmatchedResendWebhookEvents: async () => undefined } });
  t.mock.module("@/lib/notifications/pushover-core", { exports: { sendOwnerEmailFailurePushover: async () => undefined } });

  const { deliverEmailLog } = await import("./delivery");
  const deliverSyntheticSmtpFailure = () => deliverEmailLog(log.id, log.processingToken, {
    sendEmail: async () => {
      smtpCalls += 1;
      assert.ok(firstAttemptAt instanceof Date);
      throw Object.assign(new Error("synthetic SMTP failure"), { smtpDisposition: disposition });
    },
  });
  disposition = "retryable";
  assert.equal((await deliverSyntheticSmtpFailure()).status, "failed");
  assert.equal(updates.at(-1)?.data.status, EmailLogStatus.PENDING);
  assert.ok(updates.at(-1)?.data.nextAttemptAt instanceof Date);

  assert.equal(firstAttemptAt, null);
  assert.equal(updates.at(-1)?.data.deliverySnapshot, undefined);

  // The next worker claims the same frozen message and reaches SMTP again.
  log.attemptCount += 1;
  log.processingToken = "claim-retry";
  disposition = "rejected";
  assert.equal((await deliverSyntheticSmtpFailure()).status, "failed");
  assert.equal(updates.at(-1)?.data.status, EmailLogStatus.FAILED);

  assert.equal(smtpCalls, 2);
  assert.notEqual(firstAttemptAt, null);

  firstAttemptAt = null;
  disposition = "uncertain";
  const uncertain = await deliverSyntheticSmtpFailure();
  assert.equal(uncertain.status, "failed");
  assert.equal(smtpCalls, 3);
  assert.notEqual(firstAttemptAt, null);
  assert.match(uncertain.errorMessage ?? "", /SMTP odeslání je nejistý/);
});
