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

test("POST logout rejects cross-origin submit", async () => {
  const { POST } = await import("./route");
  const request = new Request("https://example.com/api/auth/logout", {
    method: "POST",
    headers: {
      host: "example.com",
      origin: "https://evil.example",
    },
  });

  const response = await POST(request);

  assert.equal(response.status, 403);
});

dbTest("POST logout revokes only the session carried by its cookie", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { createSessionToken, resolveSessionFromTokenValue } = await import("@/lib/auth/session");
  const suffix = randomUUID().slice(0, 8);
  const user = await prisma.adminUser.create({
    data: {
      email: `logout-${suffix}@example.com`,
      name: `Logout ${suffix}`,
      role: AdminRole.OWNER,
      isActive: true,
    },
  });

  try {
    const payload = { sub: user.id, email: user.email, name: user.name, role: user.role };
    const logoutToken = await createSessionToken(payload);
    const retainedToken = await createSessionToken(payload);
    assert.ok(logoutToken);
    assert.ok(retainedToken);
    const { POST } = await import("./route");
    const response = await POST(new Request("https://example.com/api/auth/logout", {
      method: "POST",
      headers: {
        host: "example.com",
        origin: "https://example.com",
        cookie: `ppstudio-admin-session=${logoutToken}`,
      },
    }));

    assert.equal(response.status, 303);
    assert.equal(await resolveSessionFromTokenValue(logoutToken), null);
    assert.equal((await resolveSessionFromTokenValue(retainedToken))?.sub, user.id);
  } finally {
    await prisma.adminUser.deleteMany({ where: { id: user.id } });
  }
});
