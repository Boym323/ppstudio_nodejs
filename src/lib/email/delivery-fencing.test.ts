import assert from "node:assert/strict";
import test from "node:test";

import { EmailAudience, EmailLogStatus, EmailLogType } from "@/generated/prisma/browser";

process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";

test("claim převzatý během renderu nesmí zahájit send EXTERNAL ani ADMIN zprávy", async (t) => {
  let audience: EmailAudience = EmailAudience.EXTERNAL;
  const log = {
    id: "email-log-fenced",
    status: EmailLogStatus.PENDING,
    attemptCount: 1,
    recipientEmail: "client@example.com",
    subject: "Test",
    templateKey: "test-template",
    payload: null,
    processingStartedAt: new Date(),
    processingToken: "old-token",
    type: EmailLogType.GENERIC,
    get audience() { return audience; },
    bookingId: null,
    communicationGeneration: 1,
    deliverySnapshot: null,
    deliveryTransport: null,
    deliveryFirstAttemptAt: null,
  };
  const db = {
    emailLog: {
      findUnique: async () => log,
      updateMany: async () => ({ count: 0 }),
    },
    booking: { findUnique: async () => null },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      emailLog: { updateMany: async () => ({ count: 0 }) },
    }),
  };
  t.mock.module("@/lib/prisma", { exports: { prisma: db } });
  t.mock.module("@/lib/email/templates", { exports: {
    renderEmailTemplate: async () => ({ subject: "Test", text: "Test", html: "<p>Test</p>" }),
  } });
  t.mock.module("@/lib/email/provider", { exports: {
    sendEmail: async () => { throw new Error("Provider nemá být zavolán"); },
    getConfiguredEmailTransport: () => "log",
    resolveEmailEnvelope: async () => ({ from: "PP Studio <studio@example.com>", replyTo: null }),
  } });
  t.mock.module("@/lib/email/retry", { exports: {
    getEmailDeliveryRetryDelayMs: () => 1000,
    getMaxEmailDeliveryAttempts: () => 3,
  } });
  t.mock.module("@/lib/email/resend-webhooks", { exports: {
    reconcileUnmatchedResendWebhookEvents: async () => undefined,
  } });
  t.mock.module("@/lib/notifications/pushover-core", { exports: {
    sendOwnerEmailFailurePushover: async () => undefined,
  } });

  const { deliverEmailLog } = await import("./delivery");
  for (const targetAudience of [EmailAudience.EXTERNAL, EmailAudience.ADMIN]) {
    audience = targetAudience;
    const oldToken = `old-${targetAudience}`;
    log.processingToken = oldToken;
    const result = await deliverEmailLog("email-log-fenced", oldToken, {
      beforeProviderSend: async () => {
        log.processingToken = `new-${targetAudience}`;
      },
    });

    assert.deepEqual(result, {
      status: "skipped",
      errorMessage: "Claim e-mailu mezitím převzal jiný worker.",
    });
  }
});
