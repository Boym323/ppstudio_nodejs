import assert from "node:assert/strict";
import test from "node:test";
import { AdminRole } from "@/generated/prisma/browser";
import type { Prisma } from "@/generated/prisma/client";
import type { createSessionToken } from "@/lib/auth/session";

process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.ADMIN_OWNER_PASSWORD ??= "change-me-owner";
process.env.ADMIN_STAFF_EMAIL ??= "staff@example.com";
process.env.ADMIN_STAFF_PASSWORD ??= "change-me-staff";
process.env.EMAIL_DELIVERY_MODE ??= "log";

type LoginOutcome = "SUCCESS" | "INVALID_PAYLOAD" | "INVALID_CREDENTIALS" | "RATE_LIMITED" | "FINGERPRINT_UNAVAILABLE" | "ORIGIN_REJECTED";

const createMockSessionToken: typeof createSessionToken = async (_payload, writeLoginAudit) => {
  await writeLoginAudit?.({} as Prisma.TransactionClient);
  return "signed-session-token";
};

function buildLoginRequest(email: string, password: string, url = "https://example.com/api/auth/login") {
  const formData = new FormData();
  formData.set("email", email);
  formData.set("password", password);

  return new Request(url, {
    method: "POST",
    headers: {
      "x-forwarded-for": "198.51.100.20",
      "user-agent": "unit-test-agent",
    },
    body: formData,
  });
}

test("POST rejects cross-origin login submit before auth work starts", async () => {
  const { createAdminLoginRouteApi } = await import("./route-api");
  const loggedOutcomes: LoginOutcome[] = [];
  const api = createAdminLoginRouteApi({
    normalizeAdminLoginEmail: () => {
      throw new Error("normalizeAdminLoginEmail should not run for rejected origin");
    },
    getAdminLoginAttemptMetadata: () => ({ ipAddress: "198.51.100.1", emailAddress: undefined, userAgent: "unit-test-agent" }),
    consumeAdminLoginRateLimit: async () => {
      throw new Error("rate-limit lookup should not run for rejected origin");
    },
    releaseAdminLoginEmailReservation: async () => {},
    writeAdminLoginAttemptLog: async ({ loginOutcome }) => { loggedOutcomes.push(loginOutcome); },
    authenticateAdmin: async () => {
      throw new Error("authenticateAdmin should not run for rejected origin");
    },
    createSessionToken: async () => {
      throw new Error("createSessionToken should not run for rejected origin");
    },
    getSessionCookie: () => ({
      name: "ppstudio-admin-session",
      options: { httpOnly: true, sameSite: "lax" as const, secure: false, path: "/", maxAge: 3600 },
    }),
    buildAbsoluteUrl: (_request, path) => new URL(path, "https://example.com"),
    isSameOriginAdminRequest: () => false,
  });

  const response = await api.POST(
    buildLoginRequest("owner@example.com", "super-safe-password"),
  );

  assert.equal(response.status, 303);
  assert.equal(
    response.headers.get("location"),
    "https://example.com/admin/prihlaseni?error=origin_check_failed",
  );
  assert.deepEqual(loggedOutcomes, ["ORIGIN_REJECTED"]);
});

test("POST returns rate_limited redirect when attempt limit is exceeded", async () => {
  const { createAdminLoginRouteApi } = await import("./route-api");
  const loggedOutcomes: LoginOutcome[] = [];

  const api = createAdminLoginRouteApi({
    normalizeAdminLoginEmail: () => "owner@example.com",
    getAdminLoginAttemptMetadata: () => ({
      ipAddress: "198.51.100.2",
      emailAddress: "admin@example.test",
      userAgent: "unit-test-agent",
    }),
    consumeAdminLoginRateLimit: async () => ({ allowed: false, ipAttempts: 20, emailFailures: 0 }),
    releaseAdminLoginEmailReservation: async () => {},
    writeAdminLoginAttemptLog: async ({ loginOutcome }) => {
      loggedOutcomes.push(loginOutcome);
    },
    authenticateAdmin: async () => {
      throw new Error("authenticateAdmin should not run when rate limited");
    },
    createSessionToken: async () => "token",
    getSessionCookie: () => ({
      name: "ppstudio-admin-session",
      options: { httpOnly: true, sameSite: "lax" as const, secure: false, path: "/", maxAge: 3600 },
    }),
    buildAbsoluteUrl: (_request, path) => new URL(path, "https://example.com"),
    isSameOriginAdminRequest: () => true,
  });

  const response = await api.POST(buildLoginRequest("owner@example.com", "super-safe-password"));

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://example.com/admin/prihlaseni?error=rate_limited");
  assert.deepEqual(loggedOutcomes, ["RATE_LIMITED"]);
});

test("POST denies login and records a diagnostic when trusted client identity is missing", async () => {
  const { createAdminLoginRouteApi } = await import("./route-api");
  const loggedOutcomes: LoginOutcome[] = [];
  const api = createAdminLoginRouteApi({
    normalizeAdminLoginEmail: () => "owner@example.com",
    getAdminLoginAttemptMetadata: () => ({ ipAddress: undefined, emailAddress: "admin@example.test", userAgent: "unit-test-agent" }),
    consumeAdminLoginRateLimit: async () => ({ allowed: false, ipAttempts: 0, emailFailures: 0, failure: "fingerprint-unavailable" }),
    releaseAdminLoginEmailReservation: async () => {},
    writeAdminLoginAttemptLog: async ({ loginOutcome }) => { loggedOutcomes.push(loginOutcome); },
    authenticateAdmin: async () => { throw new Error("authentication must not run without client fingerprint"); },
    createSessionToken: async () => "token",
    getSessionCookie: () => ({ name: "ppstudio-admin-session", options: { httpOnly: true, sameSite: "lax" as const, secure: false, path: "/", maxAge: 3600 } }),
    buildAbsoluteUrl: (_request, path) => new URL(path, "https://example.com"),
    isSameOriginAdminRequest: () => true,
  });

  const response = await api.POST(buildLoginRequest("owner@example.com", "super-safe-password"));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://example.com/admin/prihlaseni?error=rate_limit_unavailable");
  assert.deepEqual(loggedOutcomes, ["FINGERPRINT_UNAVAILABLE"]);
});

test("POST returns invalid_payload redirect for malformed form data", async () => {
  const { createAdminLoginRouteApi } = await import("./route-api");
  const loggedOutcomes: LoginOutcome[] = [];

  const api = createAdminLoginRouteApi({
    normalizeAdminLoginEmail: () => "owner@example.com",
    getAdminLoginAttemptMetadata: () => ({
      ipAddress: "198.51.100.2",
      emailAddress: "synthetic.test",
      userAgent: "unit-test-agent",
    }),
    consumeAdminLoginRateLimit: async () => ({ allowed: true, ipAttempts: 1, emailFailures: 1, emailReservationId: "reservation" }),
    releaseAdminLoginEmailReservation: async () => {},
    writeAdminLoginAttemptLog: async ({ loginOutcome }) => {
      loggedOutcomes.push(loginOutcome);
    },
    authenticateAdmin: async () => {
      throw new Error("authenticateAdmin should not run for invalid payload");
    },
    createSessionToken: async () => "token",
    getSessionCookie: () => ({
      name: "ppstudio-admin-session",
      options: { httpOnly: true, sameSite: "lax" as const, secure: false, path: "/", maxAge: 3600 },
    }),
    buildAbsoluteUrl: (_request, path) => new URL(path, "https://example.com"),
    isSameOriginAdminRequest: () => true,
  });

  const response = await api.POST(buildLoginRequest("invalid-email", "short"));

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://example.com/admin/prihlaseni?error=invalid_payload");
  assert.deepEqual(loggedOutcomes, ["INVALID_PAYLOAD"]);
});

test("POST returns invalid_credentials redirect for wrong credentials", async () => {
  const { createAdminLoginRouteApi } = await import("./route-api");
  const loggedOutcomes: LoginOutcome[] = [];

  const api = createAdminLoginRouteApi({
    normalizeAdminLoginEmail: () => "owner@example.com",
    getAdminLoginAttemptMetadata: () => ({
      ipAddress: "198.51.100.2",
      emailAddress: "synthetic.test",
      userAgent: "unit-test-agent",
    }),
    consumeAdminLoginRateLimit: async () => ({ allowed: true, ipAttempts: 1, emailFailures: 1, emailReservationId: "reservation" }),
    releaseAdminLoginEmailReservation: async () => {},
    writeAdminLoginAttemptLog: async ({ loginOutcome }) => {
      loggedOutcomes.push(loginOutcome);
    },
    authenticateAdmin: async () => null,
    createSessionToken: async () => {
      throw new Error("createSessionToken should not run for invalid credentials");
    },
    getSessionCookie: () => ({
      name: "ppstudio-admin-session",
      options: { httpOnly: true, sameSite: "lax" as const, secure: false, path: "/", maxAge: 3600 },
    }),
    buildAbsoluteUrl: (_request, path) => new URL(path, "https://example.com"),
    isSameOriginAdminRequest: () => true,
  });

  const response = await api.POST(buildLoginRequest("owner@example.com", "wrong-password-value"));

  assert.equal(response.status, 303);
  assert.equal(
    response.headers.get("location"),
    "https://example.com/admin/prihlaseni?error=invalid_credentials",
  );
  assert.deepEqual(loggedOutcomes, ["INVALID_CREDENTIALS"]);
});

test("POST sets session cookie and redirects to admin home after successful login", async () => {
  const { createAdminLoginRouteApi } = await import("./route-api");
  const loggedOutcomes: LoginOutcome[] = [];

  const api = createAdminLoginRouteApi({
    normalizeAdminLoginEmail: () => "owner@example.com",
    getAdminLoginAttemptMetadata: () => ({
      ipAddress: "198.51.100.2",
      emailAddress: "synthetic.test",
      userAgent: "unit-test-agent",
    }),
    consumeAdminLoginRateLimit: async () => ({ allowed: true, ipAttempts: 1, emailFailures: 1, emailReservationId: "reservation" }),
    releaseAdminLoginEmailReservation: async () => {},
    writeAdminLoginAttemptLog: async ({ loginOutcome }) => {
      loggedOutcomes.push(loginOutcome);
    },
    authenticateAdmin: async () => ({
      id: "admin-1",
      email: "owner@example.com",
      name: "Owner",
      role: AdminRole.OWNER,
      authVersion: 0,
    }),
    createSessionToken: createMockSessionToken,
    getSessionCookie: () => ({
      name: "ppstudio-admin-session",
      options: { httpOnly: true, sameSite: "lax" as const, secure: false, path: "/", maxAge: 43200 },
    }),
    buildAbsoluteUrl: (_request, path) => new URL(path, "https://example.com"),
    isSameOriginAdminRequest: () => true,
  });

  const response = await api.POST(buildLoginRequest("owner@example.com", "super-safe-password"));

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://example.com/admin");

  const cookieHeader = response.headers.get("set-cookie") ?? "";
  assert.match(cookieHeader, /ppstudio-admin-session=signed-session-token/);
  assert.match(cookieHeader, /HttpOnly/i);

  assert.deepEqual(loggedOutcomes, ["SUCCESS"]);
});

test("POST does not issue a session cookie when the successful login audit cannot be stored", async () => {
  const { createAdminLoginRouteApi } = await import("./route-api");
  const api = createAdminLoginRouteApi({
    normalizeAdminLoginEmail: () => "owner@example.com",
    getAdminLoginAttemptMetadata: () => ({ ipAddress: "198.51.100.20", emailAddress: "synthetic.test", userAgent: "unit-test-agent" }),
    consumeAdminLoginRateLimit: async () => ({ allowed: true, ipAttempts: 1, emailFailures: 0 }),
    releaseAdminLoginEmailReservation: async () => {},
    writeAdminLoginAttemptLog: async () => false,
    authenticateAdmin: async () => ({ id: "admin-1", email: "owner@example.com", name: "Owner", role: AdminRole.OWNER, authVersion: 0 }),
    createSessionToken: createMockSessionToken,
    getSessionCookie: () => ({ name: "ppstudio-admin-session", options: { httpOnly: true, sameSite: "lax" as const, secure: false, path: "/", maxAge: 43200 } }),
    buildAbsoluteUrl: (_request, path) => new URL(path, "https://example.com"),
    isSameOriginAdminRequest: () => true,
  });

  const response = await api.POST(buildLoginRequest("owner@example.com", "synthetic-password-value"));

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://example.com/admin/prihlaseni?error=temporarily_unavailable");
  assert.equal(response.headers.get("set-cookie"), null);
});

test("POST does not mark the session cookie secure on an HTTP E2E request", async () => {
  const { createAdminLoginRouteApi } = await import("./route-api");

  const api = createAdminLoginRouteApi({
    normalizeAdminLoginEmail: () => "owner@example.com",
    getAdminLoginAttemptMetadata: () => ({
      ipAddress: "198.51.100.2",
      emailAddress: "synthetic.test",
      userAgent: "webkit-test-agent",
    }),
    consumeAdminLoginRateLimit: async () => ({ allowed: true, ipAttempts: 1, emailFailures: 0 }),
    releaseAdminLoginEmailReservation: async () => {},
    writeAdminLoginAttemptLog: async () => {},
    authenticateAdmin: async () => ({
      id: "admin-1",
      email: "owner@example.com",
      name: "Owner",
      role: AdminRole.OWNER,
      authVersion: 0,
    }),
    createSessionToken: createMockSessionToken,
    getSessionCookie: () => ({
      name: "ppstudio-admin-session",
      options: { httpOnly: true, sameSite: "lax" as const, secure: true, path: "/", maxAge: 43200 },
    }),
    buildAbsoluteUrl: (_request, path) => new URL(path, "http://127.0.0.1:3100"),
    isSameOriginAdminRequest: () => true,
  });

  const response = await api.POST(
    buildLoginRequest("owner@example.com", "super-safe-password", "http://127.0.0.1:3100/api/auth/login"),
  );

  assert.doesNotMatch(response.headers.get("set-cookie") ?? "", /; Secure/i);
});

test("POST does not issue a session if access changed during login", async () => {
  const { createAdminLoginRouteApi } = await import("./route-api");
  const loggedOutcomes: LoginOutcome[] = [];
  const api = createAdminLoginRouteApi({
    normalizeAdminLoginEmail: () => "owner@example.com",
    getAdminLoginAttemptMetadata: () => ({ ipAddress: "198.51.100.2", emailAddress: "synthetic.test", userAgent: "unit-test-agent" }),
    consumeAdminLoginRateLimit: async () => ({ allowed: true, ipAttempts: 1, emailFailures: 0 }),
    releaseAdminLoginEmailReservation: async () => {},
    writeAdminLoginAttemptLog: async ({ loginOutcome }) => { loggedOutcomes.push(loginOutcome); },
    authenticateAdmin: async () => ({ id: "admin-1", email: "owner@example.com", name: "Owner", role: AdminRole.OWNER, authVersion: 3 }),
    createSessionToken: async () => null,
    getSessionCookie: () => ({ name: "ppstudio-admin-session", options: { httpOnly: true, sameSite: "lax" as const, secure: false, path: "/", maxAge: 43200 } }),
    buildAbsoluteUrl: (_request, path) => new URL(path, "https://example.com"),
    isSameOriginAdminRequest: () => true,
  });

  const response = await api.POST(buildLoginRequest("owner@example.com", "super-safe-password"));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://example.com/admin/prihlaseni?error=invalid_credentials");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.deepEqual(loggedOutcomes, ["INVALID_CREDENTIALS"]);
});
