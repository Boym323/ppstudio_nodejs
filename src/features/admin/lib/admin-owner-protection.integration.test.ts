import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { AdminRole } from "@/generated/prisma/browser";

(process.env as Record<string, string | undefined>).NODE_ENV = "test";
process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.EMAIL_DELIVERY_MODE ??= "log";

const dbTest = process.env.RUN_DB_INTEGRATION_TESTS === "1" ? test : test.skip;

test("nelze deaktivovat ani degradovat posledního aktivního OWNERa", async () => {
  const { wouldRemoveLastActiveOwner } = await import("./admin-owner-protection");

  assert.equal(
    wouldRemoveLastActiveOwner({
      currentRole: AdminRole.OWNER,
      currentIsActive: true,
      nextRole: AdminRole.OWNER,
      nextIsActive: false,
      activeOwnerCount: 1,
    }),
    true,
  );
  assert.equal(
    wouldRemoveLastActiveOwner({
      currentRole: AdminRole.OWNER,
      currentIsActive: true,
      nextRole: AdminRole.SALON,
      nextIsActive: true,
      activeOwnerCount: 1,
    }),
    true,
  );
});

dbTest("self-demotion je možná až při dalším aktivním OWNERovi", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { updateAdminUserWithOwnerProtection } = await import("./admin-owner-protection");
  const suffix = randomUUID().slice(0, 8);
  const { hashPassword } = await import("@/lib/auth/password");
  const passwordHash = await hashPassword("synthetic-owner-test-password");
  const [first, second] = await Promise.all(
    ["first", "second"].map((name) =>
      prisma.adminUser.create({
        data: {
          email: `${name}-owner-${suffix}@example.com`,
          name,
          role: AdminRole.OWNER,
          isActive: true,
          passwordHash,
        },
      }),
    ),
  );

  try {
    assert.equal(
      await updateAdminUserWithOwnerProtection({ userId: first.id, actorUserId: second.id, role: AdminRole.SALON }),
      "updated",
    );
    const demoted = await prisma.adminUser.findUniqueOrThrow({ where: { id: first.id } });
    assert.equal(demoted.role, AdminRole.SALON);
  } finally {
    await prisma.adminUserAuditEvent.deleteMany({ where: { targetUserId: { in: [first.id, second.id] } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: [first.id, second.id] } } });
  }
});

dbTest("OWNER bez použitelného hesla nechrání poslední použitelný účet", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { updateAdminUserWithOwnerProtection } = await import("./admin-owner-protection");
  const suffix = randomUUID().slice(0, 8);
  const { hashPassword, isUsablePasswordHash } = await import("@/lib/auth/password");
  const passwordHash = await hashPassword("synthetic-owner-test-password");
  const existingOwners = await prisma.adminUser.findMany({
    where: { role: AdminRole.OWNER, isActive: true },
    select: { passwordHash: true },
  });
  const existingUsableOwnerCount = existingOwners.filter((owner) => isUsablePasswordHash(owner.passwordHash)).length;
  const first = await prisma.adminUser.create({
    data: {
      email: `usable-owner-${suffix}@example.com`,
      name: "Usable owner",
      role: AdminRole.OWNER,
      isActive: true,
      passwordHash,
    },
  });
  const pendingOwners = await Promise.all([
    prisma.adminUser.create({
      data: {
        email: `invited-owner-${suffix}@example.com`,
        name: "Invited owner",
        role: AdminRole.OWNER,
        isActive: true,
        passwordHash: null,
        invitedAt: new Date(),
      },
    }),
    prisma.adminUser.create({
      data: {
        email: `disabled-owner-${suffix}@example.com`,
        name: "Disabled owner",
        role: AdminRole.OWNER,
        isActive: false,
        passwordHash,
      },
    }),
    prisma.adminUser.create({
      data: {
        email: `malformed-owner-${suffix}@example.com`,
        name: "Malformed owner",
        role: AdminRole.OWNER,
        isActive: true,
        passwordHash: "not-a-usable-password-hash",
      },
    }),
  ]);

  try {
    assert.equal(
      await updateAdminUserWithOwnerProtection({
        userId: first.id,
        actorUserId: first.id,
        role: AdminRole.SALON,
        isActive: false,
      }),
      existingUsableOwnerCount === 0 ? "last-active-owner" : "updated",
    );
    assert.equal(
      await updateAdminUserWithOwnerProtection({
        userId: first.id,
        actorUserId: first.id,
        role: AdminRole.SALON,
      }),
      existingUsableOwnerCount === 0 ? "last-active-owner" : "updated",
    );
    assert.equal(
      await updateAdminUserWithOwnerProtection({
        userId: pendingOwners[0].id,
        actorUserId: first.id,
        role: AdminRole.SALON,
      }),
      "updated",
    );

    await prisma.adminUser.update({
      where: { id: pendingOwners[0].id },
      data: { passwordHash },
    });
    assert.equal(
      await updateAdminUserWithOwnerProtection({
        userId: pendingOwners[0].id,
        actorUserId: first.id,
        role: AdminRole.OWNER,
        isActive: true,
      }),
      "updated",
    );
    assert.equal(
      await updateAdminUserWithOwnerProtection({
        userId: first.id,
        actorUserId: pendingOwners[0].id,
        role: AdminRole.SALON,
      }),
      "updated",
    );
  } finally {
    await prisma.adminUserAuditEvent.deleteMany({
      where: { targetUserId: { in: [first.id, ...pendingOwners.map((user) => user.id)] } },
    });
    await prisma.adminUser.deleteMany({
      where: { id: { in: [first.id, ...pendingOwners.map((user) => user.id)] } },
    });
  }
});

dbTest("souběžné změny dvou OWNERů zachovají poslední použitelný účet", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { updateAdminUserWithOwnerProtection } = await import("./admin-owner-protection");
  const suffix = randomUUID().slice(0, 8);
  const { hashPassword, isUsablePasswordHash } = await import("@/lib/auth/password");
  const passwordHash = await hashPassword("synthetic-owner-test-password");
  const existingOwners = await prisma.adminUser.findMany({
    where: { role: AdminRole.OWNER, isActive: true },
    select: { passwordHash: true },
  });
  const existingUsableOwnerCount = existingOwners.filter((owner) => isUsablePasswordHash(owner.passwordHash)).length;
  const owners = await Promise.all(
    ["one", "two"].map((name) =>
      prisma.adminUser.create({
        data: {
          email: `${name}-concurrent-owner-${suffix}@example.com`,
          name,
          role: AdminRole.OWNER,
          isActive: true,
          passwordHash,
        },
      }),
    ),
  );

  try {
    const results = await Promise.all(
      owners.map((owner) =>
        updateAdminUserWithOwnerProtection({
          userId: owner.id,
          actorUserId: owner.id,
          role: AdminRole.SALON,
        }),
      ),
    );

    assert.deepEqual(
      results.sort(),
      existingUsableOwnerCount === 0 ? ["last-active-owner", "updated"] : ["updated", "updated"],
    );
    const usableOwners = await prisma.adminUser.count({
      where: {
        role: AdminRole.OWNER,
        isActive: true,
        passwordHash: { startsWith: "scrypt$64$" },
      },
    });
    assert.ok(usableOwners >= Math.max(1, existingUsableOwnerCount));
  } finally {
    await prisma.adminUserAuditEvent.deleteMany({
      where: { targetUserId: { in: owners.map((user) => user.id) } },
    });
    await prisma.adminUser.deleteMany({ where: { id: { in: owners.map((user) => user.id) } } });
  }
});
