import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { AdminRole } from "@/generated/prisma/browser";

process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.ADMIN_OWNER_PASSWORD ??= "change-me-owner";
process.env.ADMIN_STAFF_EMAIL ??= "staff@example.com";
process.env.ADMIN_STAFF_PASSWORD ??= "change-me-staff";
process.env.EMAIL_DELIVERY_MODE ??= "log";

const dbTest = process.env.RUN_DB_INTEGRATION_TESTS === "1" ? test : test.skip;

dbTest("obnova zruší čekající zápis, dvojí doručení je idempotentní a starší revize neprojde", async () => {
  const [{ prisma }, { claimAutoLunchOperation, persistAutoLunchDayMode }, { runSerializableTransaction }] = await Promise.all([
    import("@/lib/prisma"),
    import("@/features/admin/lib/admin-auto-lunch"),
    import("@/lib/serializable-transaction"),
  ]);
  const suffix = randomUUID().slice(0, 8);
  const dateKey = "2028-10-02";
  const actor = await prisma.adminUser.create({
    data: { email: `auto-lunch-race-${suffix}@example.com`, name: `Auto lunch ${suffix}`, role: AdminRole.OWNER, isActive: true },
    select: { id: true, role: true },
  });

  const input = { area: "owner" as const, dateKey, mode: "OFF" as const, actor, expectedRevision: null, operationId: randomUUID() };
  const cancel = { ...input, operationId: randomUUID() };
  const delayed = { ...input, operationId: randomUUID() };
  const enable = { ...input, operationId: randomUUID() };
  const inFlight = { ...input, operationId: randomUUID() };

  try {
    assert.equal(await claimAutoLunchOperation(prisma, cancel, "Zrušeno při obnově"), true);
    assert.equal(await runSerializableTransaction((tx) => persistAutoLunchDayMode(tx, cancel)), false);
    assert.equal(await prisma.autoLunchDayOverride.count({ where: { dateKey } }), 0);

    const changes = await Promise.all([
      runSerializableTransaction((tx) => persistAutoLunchDayMode(tx, input)),
      runSerializableTransaction((tx) => persistAutoLunchDayMode(tx, input)),
    ]);

    assert.deepEqual(changes.sort(), [false, true]);
    assert.equal(await prisma.autoLunchDayOverride.count({ where: { dateKey } }), 1);
    assert.equal(await prisma.availabilityAuditEvent.count({ where: { dateKey, source: "auto-lunch-day-override-v1" } }), 1);

    assert.equal(await claimAutoLunchOperation(prisma, input, "Zrušeno při obnově"), false);
    const off = await prisma.availabilityAuditEvent.findFirstOrThrow({ where: { dateKey, operationId: input.operationId } });
    assert.equal(await runSerializableTransaction((tx) => persistAutoLunchDayMode(tx, {
      ...enable, mode: "AUTO", expectedRevision: off.id,
    })), true);

    // Mode has returned to AUTO, but an older request must still be rejected.
    assert.equal(await runSerializableTransaction((tx) => persistAutoLunchDayMode(tx, delayed)), "stale");
    assert.equal(await prisma.autoLunchDayOverride.count({ where: { dateKey } }), 0);
    const auto = await prisma.availabilityAuditEvent.findFirstOrThrow({ where: { dateKey, operationId: enable.operationId } });
    const commit = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    const pending = runSerializableTransaction(async (tx) => {
      const changed = await persistAutoLunchDayMode(tx, { ...inFlight, expectedRevision: auto.id });
      written.resolve();
      await commit.promise;
      return changed;
    });
    try {
      await Promise.race([written.promise, pending]);
      const recover = claimAutoLunchOperation(prisma, inFlight, "Zrušeno při obnově").then(async (claimed) => {
        assert.equal(claimed, false);
        assert.equal(await prisma.autoLunchDayOverride.count({ where: { dateKey } }), 1);
      });

      // The write is still invisible on another connection until commit.
      assert.equal(await prisma.autoLunchDayOverride.count({ where: { dateKey } }), 0);
      commit.resolve();
      await recover;
      assert.equal(await pending, true);
    } finally {
      commit.resolve();
      await pending;
    }
  } finally {
    await prisma.availabilityOperation.deleteMany({
      where: { operationId: { startsWith: `auto-lunch:${actor.id}:` } },
    });
    await prisma.availabilityAuditEvent.deleteMany({ where: { dateKey, source: "auto-lunch-day-override-v1" } });
    await prisma.autoLunchDayOverride.deleteMany({ where: { dateKey } });
    await prisma.adminUser.delete({ where: { id: actor.id } });
  }
});
