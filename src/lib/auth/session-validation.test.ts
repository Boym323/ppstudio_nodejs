import assert from "node:assert/strict";
import test from "node:test";

process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.EMAIL_DELIVERY_MODE ??= "log";

test("serverová autorizace odmítne relaci po absolutním limitu i s platným JWT exp", async (t) => {
  const { prisma } = await import("@/lib/prisma");
  const { resolveSessionFromTokenValue } = await import("./session");
  const { createSessionToken, SESSION_ABSOLUTE_MAX_AGE } = await import("./session-token");
  const originalFindUnique = prisma.adminSession.findUnique;
  const findSession = t.mock.fn(async () => ({
    userId: "admin-1",
    authVersion: 0,
    absoluteExpiresAt: new Date(Date.now() + SESSION_ABSOLUTE_MAX_AGE * 1000),
    revokedAt: null,
    user: { id: "admin-1", email: "owner@example.com", name: "Owner", role: "OWNER", isActive: true, authVersion: 0 },
  }));
  Object.defineProperty(prisma.adminSession, "findUnique", { configurable: true, value: findSession, writable: true });
  t.after(() => Object.defineProperty(prisma.adminSession, "findUnique", { configurable: true, value: originalFindUnique, writable: true }));
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub: "admin-1", email: "owner@example.com", name: "Owner", role: "OWNER" as const, authVersion: 0 };

  const expiredSession = await createSessionToken(payload, {
    nowEpochSeconds: now,
    sessionStartedAt: now - SESSION_ABSOLUTE_MAX_AGE,
    sessionId: "00000000-0000-4000-8000-000000000001",
  });
  assert.equal(await resolveSessionFromTokenValue(expiredSession), null);
  assert.equal(findSession.mock.callCount(), 0);

  const validSession = await createSessionToken(payload, { nowEpochSeconds: now, sessionId: "00000000-0000-4000-8000-000000000001" });
  assert.equal((await resolveSessionFromTokenValue(validSession))?.sub, payload.sub);
  assert.equal(findSession.mock.callCount(), 1);
});

test("serverová autorizace odmítne relaci při výpadku databáze", async (t) => {
  const { prisma } = await import("@/lib/prisma");
  const { resolveSessionFromTokenValue } = await import("./session");
  const { createSessionToken } = await import("./session-token");
  const originalFindUnique = prisma.adminSession.findUnique;
  Object.defineProperty(prisma.adminSession, "findUnique", {
    configurable: true,
    value: async () => { throw new Error("synthetic database outage"); },
    writable: true,
  });
  t.after(() => Object.defineProperty(prisma.adminSession, "findUnique", { configurable: true, value: originalFindUnique, writable: true }));
  const token = await createSessionToken({
    sub: "admin-1",
    email: "owner@example.com",
    name: "Owner",
    role: "OWNER",
    authVersion: 0,
  }, { sessionId: "00000000-0000-4000-8000-000000000002" });

  assert.equal(await resolveSessionFromTokenValue(token), null);
});
