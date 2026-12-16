import assert from "node:assert/strict";
import test from "node:test";

import { EmailLogStatus } from "@/generated/prisma/browser";

process.env.DATABASE_URL ??= "postgresql://tester:synthetic@127.0.0.1:5432/ppstudio_test?schema=public";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.test";
process.env.ADMIN_SESSION_SECRET ??= "synthetic-test-secret-with-at-least-32-characters";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.test";

type FakeEmailLog = {
  id: string;
  status: EmailLogStatus;
  attemptCount: number;
  recipientEmail: string;
  subject: string;
  templateKey: string;
  payload: null;
  processingStartedAt: Date | null;
  processingToken: string | null;
  type: "GENERIC";
  audience: "ADMIN";
  bookingId: null;
  communicationGeneration: number;
  deliverySnapshot: unknown;
  deliveryTransport: "resend";
  deliveryFirstAttemptAt: Date;
};

test("transport pause vrací pokusy, čeká na platný claim a zachová retry snapshot", async (t) => {
  const firstAttemptAt = new Date("2099-08-17T08:00:00.000Z");
  const snapshot = {
    version: 1,
    to: "client@example.test",
    subject: "Frozen subject",
    html: "<p>Frozen body</p>",
    text: "Frozen body",
    from: "PP Studio <studio@example.test>",
    replyTo: null,
    attachments: [],
  };
  let configuredTransport: "log" | "resend" = "log";
  let simulateConcurrentClaim = false;
  let record: FakeEmailLog = {
    id: "email-log-transport-pause-test",
    status: EmailLogStatus.PENDING,
    attemptCount: 0,
    recipientEmail: "client@example.test",
    subject: "Original subject",
    templateKey: "generic-v1",
    payload: null,
    processingStartedAt: null,
    processingToken: null,
    type: "GENERIC",
    audience: "ADMIN",
    bookingId: null,
    communicationGeneration: 7,
    deliverySnapshot: snapshot,
    deliveryTransport: "resend",
    deliveryFirstAttemptAt: firstAttemptAt,
  };
  const updates: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];

  t.mock.module("@/lib/prisma", {
    exports: {
      prisma: {
        emailLog: {
          findUnique: async () => {
            const claimedRecord = record;
            if (simulateConcurrentClaim) {
              simulateConcurrentClaim = false;
              record = { ...record, attemptCount: record.attemptCount + 1, processingToken: "new-claim", processingStartedAt: new Date() };
            }
            return claimedRecord;
          },
          updateMany: async (args: unknown) => {
            const update = args as { where: Record<string, unknown>; data: Record<string, unknown> };
            updates.push(update);
            const attemptCondition = update.where.attemptCount as { gt?: number } | undefined;
            if (
              update.where.id !== record.id
              || update.where.status !== record.status
              || update.where.processingToken !== record.processingToken
              || (attemptCondition?.gt !== undefined && record.attemptCount <= attemptCondition.gt)
            ) return { count: 0 };

            const decrement = (update.data.attemptCount as { decrement?: number } | undefined)?.decrement ?? 0;
            const data = Object.fromEntries(Object.entries(update.data).filter(([, value]) => value !== undefined));
            record = { ...record, ...data, attemptCount: record.attemptCount - decrement } as FakeEmailLog;
            return { count: 1 };
          },
        },
        booking: { findUnique: async () => null },
      },
    },
  });
  t.mock.module("@/lib/email/templates", {
    exports: { renderEmailTemplate: async () => { throw new Error("zmrazený snapshot se nesmí znovu renderovat"); } },
  });
  t.mock.module("@/lib/email/provider", {
    exports: {
      getConfiguredEmailTransport: () => configuredTransport,
      resolveEmailEnvelope: async () => ({ from: "PP Studio <studio@example.test>", replyTo: null }),
      sendEmail: async () => { throw new Error("test musí předat mock transport"); },
    },
  });
  t.mock.module("@/lib/email/retry", {
    exports: { getEmailDeliveryRetryDelayMs: () => 1_000, getMaxEmailDeliveryAttempts: () => 3 },
  });
  t.mock.module("@/lib/email/resend-webhooks", { exports: { reconcileUnmatchedResendWebhookEvents: async () => undefined } });
  t.mock.module("@/lib/notifications/pushover-core", { exports: { sendOwnerEmailFailurePushover: async () => undefined } });

  const { deliverEmailLog } = await import("./delivery");
  const claim = (token: string) => {
    record = { ...record, attemptCount: record.attemptCount + 1, processingToken: token, processingStartedAt: new Date() };
  };

  for (const token of ["pause-claim-1", "pause-claim-2"]) {
    claim(token);
    const outcome = await deliverEmailLog(record.id, token);
    assert.equal(outcome.status, "deferred");
    assert.equal(record.attemptCount, 0);
    assert.equal(record.processingToken, null);
    assert.deepEqual(record.deliverySnapshot, snapshot);
    assert.equal(record.deliveryFirstAttemptAt, firstAttemptAt);
    const update = updates.at(-1)!;
    assert.equal(update.where.processingToken, token);
    assert.deepEqual(update.where.attemptCount, { gt: 0 });
    assert.deepEqual(update.data.attemptCount, { decrement: 1 });
    assert.equal("deliverySnapshot" in update.data, false);
    assert.equal("deliveryFirstAttemptAt" in update.data, false);
  }

  configuredTransport = "resend";
  claim("restored-transport-claim");
  const sentMessages: unknown[] = [];
  t.mock.method(console, "error", () => undefined);
  const retryOutcome = await deliverEmailLog(record.id, "restored-transport-claim", {
    sendEmail: async (message) => {
      sentMessages.push(message);
      throw new Error("temporary Resend failure");
    },
  });
  assert.equal(retryOutcome.status, "failed");
  assert.equal(record.status, EmailLogStatus.PENDING);
  assert.equal(record.attemptCount, 1);
  assert.equal(record.processingToken, null);
  assert.deepEqual(record.deliverySnapshot, snapshot);
  assert.equal(record.deliveryFirstAttemptAt, firstAttemptAt);
  assert.equal((sentMessages[0] as { idempotencyKey: string }).idempotencyKey, `email-log/${record.id}`);

  configuredTransport = "log";
  claim("stale-claim");
  simulateConcurrentClaim = true;
  const staleOutcome = await deliverEmailLog(record.id, "stale-claim");
  assert.equal(staleOutcome.status, "skipped");
  assert.equal(record.attemptCount, 3);
  assert.equal(record.processingToken, "new-claim");
  const rejectedCompensation = updates.at(-1)!;
  assert.equal(rejectedCompensation.where.processingToken, "stale-claim");
  assert.deepEqual(rejectedCompensation.where.attemptCount, { gt: 0 });
  assert.deepEqual(rejectedCompensation.data.attemptCount, { decrement: 1 });
});
