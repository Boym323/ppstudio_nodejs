import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { BookingSubmissionOutcome } from "@/generated/prisma/client";
import { selectPublicBookingRateLimitNotificationSource } from "@/features/booking/lib/public-booking-rate-limit-notification";

process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";

const dbTest = process.env.RUN_DB_INTEGRATION_TESTS === "1" ? test : test.skip;

dbTest("veřejný booking rate-limit posílá nejvýše jednu Pushover zprávu za zdroj a 10 minut", async () => {
  const [{ prisma }, { sendOwnerPublicBookingRateLimitPushover }, { PUBLIC_BOOKING_RATE_LIMIT_NOTIFICATION_TYPE, getBookingEmailCooldownKey }] = await Promise.all([
    import("@/lib/prisma"),
    import("@/lib/notifications/pushover-core"),
    import("@/lib/notifications/pushover-cooldown"),
  ]);
  const runId = randomUUID();
  const sourceKey = `test-ip-${runId}`;
  const otherSourceKey = `test-ip-other-${runId}`;
  const concurrentSourceKey = `test-ip-concurrent-${runId}`;
  const emailSourceAddress = `test-${runId}@example.test`;
  const emailCooldownKey = getBookingEmailCooldownKey(emailSourceAddress);
  const firstAt = new Date("2026-08-16T12:00:00.000Z");
  const sentInputs: Array<{ title: string; message: string; context?: Record<string, string | number | boolean | null> }> = [];
  const dependencies = {
    isConfigured: () => true,
    sendPushover: async (input: { title: string; message: string; context?: Record<string, string | number | boolean | null> }) => {
      sentInputs.push(input);
    },
  };
  const logIds: string[] = [];

  async function blockedRequest(source: string, now: Date) {
    const log = await prisma.bookingSubmissionLog.create({
      data: {
        ipAddress: source,
        outcome: BookingSubmissionOutcome.BLOCKED,
        failureCode: "RATE_LIMITED",
        failureReason: "Příliš mnoho pokusů v krátkém čase.",
        createdAt: now,
        updatedAt: now,
      },
    });
    logIds.push(log.id);

    await sendOwnerPublicBookingRateLimitPushover({
      sourceKey: source,
      sourceKind: "ip",
      ipAttempts: 8,
      emailFailures: 0,
      now,
    }, dependencies);
  }

  try {
    // A: první blokace předá zprávu do Pushover dispatchu.
    await blockedRequest(sourceKey, firstAt);
    assert.equal(sentInputs.length, 1);
    assert.match(sentInputs[0].message, /Zdroj: IP limit/);
    assert.doesNotMatch(JSON.stringify(sentInputs[0]), /test-ip-/);

    // B + F: opakování po 30 s se potlačí, ale auditní řádek vznikne.
    await blockedRequest(sourceKey, new Date(firstAt.getTime() + 30_000));
    assert.equal(sentInputs.length, 1);
    assert.equal(await prisma.bookingSubmissionLog.count({ where: { id: { in: logIds } } }), 2);

    // C: IP alert cooldown does not persist or send the source address.
    await blockedRequest(otherSourceKey, new Date(firstAt.getTime() + 30_000));
    assert.equal(sentInputs.length, 1);

    // D: po uplynutí celých 10 minut lze zprávu poslat znovu.
    await blockedRequest(sourceKey, new Date(firstAt.getTime() + 10 * 60_000 + 1));
    assert.equal(sentInputs.length, 2);

    // E: advisory lock zajistí jediný claim i při souběžných requestech.
    await Promise.all(Array.from({ length: 20 }, () => blockedRequest(concurrentSourceKey, firstAt)));
    assert.equal(sentInputs.length, 2);
    assert.equal(
      await prisma.bookingSubmissionLog.count({ where: { ipAddress: concurrentSourceKey, failureCode: "RATE_LIMITED" } }),
      20,
    );

    // E: stejný e-mail z různých IP používá stejný e-mailový cooldown.
    const emailFromFirstIp = selectPublicBookingRateLimitNotificationSource({
      ipRateLimitAllowed: true,
      ipAddress: `test-ip-email-one-${runId}`,
      emailAddress: emailSourceAddress,
    });
    const emailFromSecondIp = selectPublicBookingRateLimitNotificationSource({
      ipRateLimitAllowed: true,
      ipAddress: `test-ip-email-two-${runId}`,
      emailAddress: emailSourceAddress,
    });
    await sendOwnerPublicBookingRateLimitPushover({
      sourceKey: emailFromFirstIp.sourceKey!,
      sourceKind: emailFromFirstIp.sourceKind,
      now: firstAt,
    }, dependencies);
    await sendOwnerPublicBookingRateLimitPushover({
      sourceKey: emailFromSecondIp.sourceKey!,
      sourceKind: emailFromSecondIp.sourceKind,
      now: new Date(firstAt.getTime() + 30_000),
    }, dependencies);
    assert.equal(sentInputs.length, 3);
    assert.match(emailCooldownKey, /^[a-f0-9]{64}$/);
    const emailCooldowns = await prisma.pushoverNotificationCooldown.findMany({
      where: {
        eventType: PUBLIC_BOOKING_RATE_LIMIT_NOTIFICATION_TYPE,
        sourceKey: { in: [emailCooldownKey, emailSourceAddress] },
      },
      select: { sourceKey: true },
    });
    assert.deepEqual(emailCooldowns, [{ sourceKey: emailCooldownKey }]);
    assert.doesNotMatch(JSON.stringify(sentInputs.at(-1)), /@example\.test/);
  } finally {
    await prisma.bookingSubmissionLog.deleteMany({ where: { id: { in: logIds } } });
    await prisma.pushoverNotificationCooldown.deleteMany({
      where: {
        eventType: PUBLIC_BOOKING_RATE_LIMIT_NOTIFICATION_TYPE,
        sourceKey: { in: ["ip-rate-limit", emailCooldownKey, emailSourceAddress] },
      },
    });
  }
});
