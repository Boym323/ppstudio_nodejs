import assert from "node:assert/strict";
import test from "node:test";

import { EmailAudience, EmailLogStatus, EmailLogType } from "@/generated/prisma/browser";

process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";

test("nejistý Resend výsledek po deduplikační lhůtě se automaticky znovu neposílá", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2030-01-02T00:00:00.000Z") });
  const updates: Array<{ data: Record<string, unknown> }> = [];
  const log = {
    id: "email-log-uncertain",
    status: EmailLogStatus.PENDING,
    attemptCount: 2,
    recipientEmail: "client@example.com",
    subject: "Frozen",
    templateKey: "test-template",
    payload: null,
    processingStartedAt: new Date(),
    processingToken: "claim-token",
    type: EmailLogType.GENERIC,
    audience: EmailAudience.EXTERNAL,
    bookingId: null,
    communicationGeneration: 1,
    deliverySnapshot: {
      version: 1,
      to: "client@example.com",
      subject: "Frozen",
      html: "<p>Frozen</p>",
      text: "Frozen",
      from: "PP Studio <studio@example.com>",
      replyTo: null,
      attachments: [],
    },
    deliveryTransport: "resend",
    deliveryFirstAttemptAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
  };
  const db = {
    emailLog: {
      findUnique: async () => log,
      updateMany: async (args: { data: Record<string, unknown> }) => {
        updates.push(args);
        return { count: 1 };
      },
    },
    booking: { findUnique: async () => null },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback({
      emailLog: { updateMany: async () => ({ count: 1 }) },
    }),
  };
  t.mock.module("@/lib/prisma", { exports: { prisma: db } });
  t.mock.module("@/lib/email/templates", { exports: {
    renderEmailTemplate: async () => ({ subject: "unused", text: "unused", html: "unused" }),
  } });
  t.mock.module("@/lib/email/provider", { exports: {
    sendEmail: async () => { throw new Error("Provider nemá být zavolán"); },
    getConfiguredEmailTransport: () => "resend",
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
  const result = await deliverEmailLog(log.id, "claim-token");

  assert.equal(result.status, "failed");
  assert.match(result.errorMessage ?? "", /deduplikační okno již uplynulo/);
  assert.equal(updates.length, 1);
  assert.equal(updates[0]?.data.status, EmailLogStatus.FAILED);
  assert.ok(updates[0]?.data.deliverySnapshot);
});
