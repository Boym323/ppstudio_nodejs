import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";

process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL = "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.ADMIN_OWNER_PASSWORD ??= "change-me-owner";
process.env.ADMIN_STAFF_EMAIL ??= "staff@example.com";
process.env.ADMIN_STAFF_PASSWORD ??= "change-me-staff";
process.env.EMAIL_DELIVERY_MODE ??= "log";

const cookieName = "ppstudio-admin-session";

async function createValidSessionToken(expiresIn = "10d", sessionStartedAt?: number) {
  const secret = new TextEncoder().encode(process.env.ADMIN_SESSION_SECRET);
  const token = new SignJWT({
    sub: "admin-1",
    email: "owner@example.com",
    name: "Owner",
    role: "OWNER",
    authVersion: 0,
    ...(typeof sessionStartedAt === "number" ? { sessionStartedAt } : {}),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setJti("00000000-0000-4000-8000-000000000001")
    .setIssuedAt();

  return token.setExpirationTime(expiresIn).sign(secret);
}

test("proxy redirects to login when admin session cookie is missing", async () => {
  const { proxy } = await import("./proxy");
  const request = new NextRequest("https://example.com/admin/rezervace");

  const response = await proxy(request);

  assert.equal(response.status, 307);
  assert.equal(
    response.headers.get("location"),
    "https://example.com/admin/prihlaseni?next=%2Fadmin%2Frezervace",
  );
});

test("proxy redirects and clears cookie when admin session token is invalid", async () => {
  const { proxy } = await import("./proxy");
  const request = new NextRequest("https://example.com/admin/rezervace", {
    headers: {
      cookie: `${cookieName}=invalid-token-value`,
    },
  });

  const response = await proxy(request);

  assert.equal(response.status, 307);
  assert.equal(
    response.headers.get("location"),
    "https://example.com/admin/prihlaseni?next=%2Fadmin%2Frezervace",
  );

  const setCookie = response.headers.get("set-cookie") ?? "";
  assert.match(setCookie, new RegExp(`${cookieName}=;`));
});

test("proxy allows admin route with valid signed session token", async () => {
  const { proxy } = await import("./proxy");
  const token = await createValidSessionToken();
  const request = new NextRequest("https://example.com/admin/rezervace", {
    headers: {
      cookie: `${cookieName}=${token}`,
    },
  });

  const response = await proxy(request);

  assert.equal(response.status, 200);
});

test("proxy refreshes an active session cookie when token is close to expiration", async (t) => {
  const { prisma } = await import("@/lib/prisma");
  const originalFindUnique = prisma.adminSession.findUnique;
  Object.defineProperty(prisma.adminSession, "findUnique", {
    configurable: true,
    value: async () => ({
      userId: "admin-1",
      authVersion: 0,
      absoluteExpiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      user: { isActive: true, authVersion: 0 },
    }),
    writable: true,
  });
  t.after(() => Object.defineProperty(prisma.adminSession, "findUnique", { configurable: true, value: originalFindUnique, writable: true }));
  const { proxy } = await import("./proxy");
  const token = await createValidSessionToken("10m");
  const request = new NextRequest("https://example.com/admin/rezervace", {
    headers: {
      cookie: `${cookieName}=${token}`,
    },
  });

  const response = await proxy(request);

  assert.equal(response.status, 200);
  const setCookie = response.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /ppstudio-admin-session=/);
  assert.doesNotMatch(setCookie, new RegExp(`${cookieName}=;`));
});

test("proxy neprodlouží relaci při selhání DB kontroly", async (t) => {
  const { prisma } = await import("@/lib/prisma");
  const originalFindUnique = prisma.adminSession.findUnique;
  Object.defineProperty(prisma.adminSession, "findUnique", {
    configurable: true,
    value: async () => { throw new Error("synthetic database outage"); },
    writable: true,
  });
  t.after(() => Object.defineProperty(prisma.adminSession, "findUnique", { configurable: true, value: originalFindUnique, writable: true }));
  const { proxy } = await import("./proxy");
  const token = await createValidSessionToken("10m");
  const request = new NextRequest("https://example.com/admin/rezervace", {
    headers: { cookie: `${cookieName}=${token}` },
  });

  const response = await proxy(request);
  assert.equal(response.status, 307);
  assert.match(response.headers.get("set-cookie") ?? "", new RegExp(`${cookieName}=;`));
});

test("proxy rejects legacy session JWT without server session identity", async () => {
  const secret = new TextEncoder().encode(process.env.ADMIN_SESSION_SECRET);
  const token = await new SignJWT({ sub: "admin-1", email: "owner@example.com", name: "Owner", role: "OWNER" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(secret);
  const { proxy } = await import("./proxy");
  const request = new NextRequest("https://example.com/admin/rezervace", {
    headers: { cookie: `${cookieName}=${token}` },
  });

  const response = await proxy(request);
  assert.equal(response.status, 307);
  assert.match(response.headers.get("set-cookie") ?? "", new RegExp(`${cookieName}=;`));
});

test("proxy rejects session after absolute max age", async () => {
  const { proxy } = await import("./proxy");
  const { SESSION_ABSOLUTE_MAX_AGE } = await import("@/lib/auth/session-token");
  const now = Math.floor(Date.now() / 1000);
  const oldSessionStartedAt = now - SESSION_ABSOLUTE_MAX_AGE - 60;
  const token = await createValidSessionToken("10m", oldSessionStartedAt);
  const request = new NextRequest("https://example.com/admin/rezervace", {
    headers: {
      cookie: `${cookieName}=${token}`,
    },
  });

  const response = await proxy(request);

  assert.equal(response.status, 307);
  assert.equal(
    response.headers.get("location"),
    "https://example.com/admin/prihlaseni?next=%2Fadmin%2Frezervace",
  );
});

test("proxy allows invite route without session token", async () => {
  const { proxy } = await import("./proxy");
  const request = new NextRequest("https://example.com/admin/pozvanka/test-token");

  const response = await proxy(request);

  assert.equal(response.status, 200);
});
