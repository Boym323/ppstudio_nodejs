import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { AdminRole } from "@/generated/prisma/browser";

process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.EMAIL_DELIVERY_MODE ??= "log";

const dbTest = process.env.RUN_DB_INTEGRATION_TESTS === "1" ? test : test.skip;

dbTest("service availability flags are audited atomically without a price log", async () => {
  const [{ prisma }, { setServiceOperationalFlag }] = await Promise.all([
    import("@/lib/prisma"),
    import("./service-change-operations"),
  ]);
  const suffix = randomUUID().slice(0, 8);
  const actor = await prisma.adminUser.create({ data: { email: `service-audit-${suffix}@example.com`, name: "Service audit", role: AdminRole.SALON } });
  const category = await prisma.serviceCategory.create({ data: { name: `Audit ${suffix}`, slug: `audit-${suffix}` } });
  const service = await prisma.service.create({
    data: {
      categoryId: category.id,
      name: `Audit service ${suffix}`,
      slug: `audit-service-${suffix}`,
      durationMinutes: 60,
      isActive: true,
      isPubliclyBookable: true,
      publicIntro: "Dostatečně dlouhý veřejný úvod.",
    },
  });

  try {
    const changeFlag = async (field: "isActive" | "isPubliclyBookable", value: boolean, expectedUpdatedAt?: Date) => {
      const current = await prisma.service.findUniqueOrThrow({ where: { id: service.id }, select: { updatedAt: true } });
      return setServiceOperationalFlag({ serviceId: service.id, actorUserId: actor.id, field, value, expectedUpdatedAt: expectedUpdatedAt ?? current.updatedAt });
    };
    const loadedRevision = service.updatedAt;
    assert.equal(await changeFlag("isActive", false, loadedRevision), true);
    const audit = await prisma.serviceChangeLog.findFirstOrThrow({ where: { serviceId: service.id } });
    assert.deepEqual(audit.before, { isActive: true });
    assert.deepEqual(audit.after, { isActive: false });
    assert.equal(audit.actorUserId, actor.id);
    assert.equal(await prisma.servicePriceChangeLog.count({ where: { serviceId: service.id } }), 0);

    assert.equal(await changeFlag("isActive", true, loadedRevision), false, "stale quick action must not change service or log audit");
    assert.equal(await changeFlag("isPubliclyBookable", false), true);
    assert.equal(await changeFlag("isPubliclyBookable", true), true);
    assert.equal(await changeFlag("isActive", false), true);
    assert.equal(await prisma.serviceChangeLog.count({ where: { serviceId: service.id } }), 3);

    const activeRevision = await prisma.service.findUniqueOrThrow({ where: { id: service.id }, select: { updatedAt: true } });
    await assert.rejects(() => setServiceOperationalFlag({
      serviceId: service.id,
      actorUserId: `missing-${suffix}`,
      field: "isActive",
      value: true,
      expectedUpdatedAt: activeRevision.updatedAt,
    }));
    const afterFailure = await prisma.service.findUniqueOrThrow({ where: { id: service.id } });
    assert.equal(afterFailure.isActive, false);
    assert.equal(await prisma.serviceChangeLog.count({ where: { serviceId: service.id } }), 3);
  } finally {
    await prisma.serviceChangeLog.deleteMany({ where: { serviceId: service.id } });
    await prisma.service.delete({ where: { id: service.id } });
    await prisma.serviceCategory.delete({ where: { id: category.id } });
    await prisma.adminUser.delete({ where: { id: actor.id } });
  }
});

dbTest("quick publication uses the public intro rule and rejects invalid service without audit", async () => {
  const [{ prisma }, { setServiceOperationalFlag }] = await Promise.all([
    import("@/lib/prisma"), import("./service-change-operations"),
  ]);
  const suffix = randomUUID().slice(0, 8);
  const actor = await prisma.adminUser.create({ data: { email: `service-public-${suffix}@example.com`, name: "Service public", role: AdminRole.SALON } });
  const category = await prisma.serviceCategory.create({ data: { name: `Public ${suffix}`, slug: `public-${suffix}` } });
  const service = await prisma.service.create({ data: { categoryId: category.id, name: "Interní služba", slug: `internal-${suffix}`, durationMinutes: 45, isActive: true, isPubliclyBookable: false, publicIntro: null } });
  try {
    await assert.rejects(() => setServiceOperationalFlag({ serviceId: service.id, actorUserId: actor.id, field: "isPubliclyBookable", value: true, expectedUpdatedAt: service.updatedAt }), /alespoň 12 znaků/);
    const unchanged = await prisma.service.findUniqueOrThrow({ where: { id: service.id } });
    assert.equal(unchanged.isPubliclyBookable, false);
    assert.equal(await prisma.serviceChangeLog.count({ where: { serviceId: service.id } }), 0);
  } finally {
    await prisma.serviceChangeLog.deleteMany({ where: { serviceId: service.id } });
    await prisma.service.delete({ where: { id: service.id } });
    await prisma.serviceCategory.delete({ where: { id: category.id } });
    await prisma.adminUser.delete({ where: { id: actor.id } });
  }
});
