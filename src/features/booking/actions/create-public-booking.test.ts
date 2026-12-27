import assert from "node:assert/strict";
import { mock, test } from "node:test";

process.env.NEXT_PUBLIC_APP_NAME = "PP Studio";
process.env.NEXT_PUBLIC_APP_URL = "https://example.com";
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/ppstudio_test";
process.env.ADMIN_SESSION_SECRET = "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL = "owner@example.com";
process.env.ADMIN_OWNER_PASSWORD = "test-owner-password";
process.env.ADMIN_STAFF_EMAIL = "staff@example.com";
process.env.ADMIN_STAFF_PASSWORD = "test-staff-password";
process.env.EMAIL_DELIVERY_MODE = "log";
process.env.PUSHOVER_ENABLED = "false";

test("chyba uvolnění limitu po vytvoření rezervace nezmění úspěch", async (t) => {
  const logs: Array<{ outcome: string; bookingId?: string; failureCode?: string; emailAddress?: string }> = [];
  let fingerprintMissing = false;
  let ipLimitExceeded = false;
  let bookingCreateCount = 0;
  let publicOperationLookupCount = 0;
  let publicOperationFingerprint: string | null = null;
  const rateLimitScopes: string[] = [];
  const failure = new Error("syntetická chyba úklidu");
  const confirmation = { bookingId: "booking-test" };
  const errorLog = t.mock.method(console, "error", () => {});
  mock.module("next/headers", { namedExports: { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) } });
  mock.module("@/lib/prisma", { namedExports: { prisma: { bookingSubmissionLog: { create: async ({ data }: { data: typeof logs[number] }) => { logs.push(data); } }, publicBookingOperation: { findUnique: async () => { publicOperationLookupCount += 1; return publicOperationFingerprint ? { fingerprint: publicOperationFingerprint } : null; } } } } });
  mock.module("@/lib/security/atomic-rate-limit", { namedExports: {
    consumeAtomicRateLimit: async ({ scope }: { scope: string }) => {
      rateLimitScopes.push(scope);
      return fingerprintMissing
        ? ({ allowed: false, attempts: 0, failure: "fingerprint-unavailable" as const })
        : ipLimitExceeded
          ? ({ allowed: false, attempts: 8 })
        : ({ allowed: true, attempts: 1, reservationId: "rate-limit-test" });
    },
    releaseAtomicRateLimitReservation: async (reservationId?: string) => { if (reservationId) throw failure; },
  } });
  mock.module("@/features/booking/lib/booking-public", { namedExports: {
    createPublicBooking: async () => { bookingCreateCount += 1; return confirmation; },
    normalizeClientEmail: (value: string) => value.trim().toLowerCase(),
    normalizeClientPhone: (value?: string) => value,
    isValidClientPhoneInput: () => true,
    isSlotUnavailableDueToBookingConflict: () => false,
    CLIENT_PHONE_FORMAT_MESSAGE: "Neplatný telefon",
    PublicBookingError: class extends Error {},
    publicBookingErrorCodes: {},
  } });
  mock.module("@/lib/notifications/pushover", { namedExports: { sendOwnerPublicBookingRateLimitPushover: async () => {}, sendOwnerSystemErrorPushover: async () => {} } });
  const { createPublicBookingAction } = await import("./create-public-booking");
  const form = new FormData();
  for (const [key, value] of Object.entries({ operationKey: "4b4d5317-6a71-47bc-a7db-d12409d4ef63", serviceId: "service", slotId: "slot", startsAt: "2026-12-20T10:00:00Z", fullName: "Test Klientka", email: "test@example.com" })) form.set(key, value);

  const result = await createPublicBookingAction({ status: "idle" }, form);
  assert.equal(result.status, "success");
  assert.deepEqual(result.confirmation, confirmation);
  assert.deepEqual(logs.map(({ outcome, bookingId }) => ({ outcome, bookingId })), [{ outcome: "SUCCESS", bookingId: "booking-test" }]);
  assert.equal(logs[0]?.emailAddress, "test@example.com");
  assert.ok(errorLog.mock.calls.some((call) =>
    call.arguments[0] === "Failed to release public booking email rate limit reservation after booking creation"
    && (call.arguments[1] as { errorType?: string }).errorType === "Error"));
  const { resolvePublicBookingIdempotency } = await import("@/features/booking/lib/booking-public/idempotency");
  const idempotency = resolvePublicBookingIdempotency("4b4d5317-6a71-47bc-a7db-d12409d4ef63", {
    serviceId: "service",
    slotId: "slot",
    startsAt: "2026-12-20T10:00:00.000Z",
    fullName: "Test Klientka",
    email: "test@example.com",
    phone: "",
    clientNote: "",
    voucherCode: "",
  });
  assert.ok(idempotency);
  publicOperationFingerprint = idempotency.requestFingerprint;
  rateLimitScopes.length = 0;
  const replay = await createPublicBookingAction({ status: "idle" }, form);
  assert.equal(replay.status, "replayed");
  assert.deepEqual(rateLimitScopes, ["public-booking-ip"]);
  assert.equal(bookingCreateCount, 1);

  ipLimitExceeded = true;
  rateLimitScopes.length = 0;
  const lookupsBeforeIpBlock = publicOperationLookupCount;
  form.set("operationKey", "4b4d5317-6a71-17bc-a7db-d12409d4ef63");
  const blockedReplay = await createPublicBookingAction({ status: "idle" }, form);
  assert.equal(blockedReplay.status, "error");
  assert.equal(blockedReplay.errorCode, "RATE_LIMITED");
  assert.deepEqual(rateLimitScopes, ["public-booking-ip"]);
  assert.equal(publicOperationLookupCount, lookupsBeforeIpBlock);
  form.set("operationKey", "4b4d5317-6a71-47bc-a7db-d12409d4ef63");

  ipLimitExceeded = false;
  rateLimitScopes.length = 0;
  const invalidEmail = form.get("email");
  form.set("email", "not-an-email");
  const invalidEmailResult = await createPublicBookingAction({ status: "idle" }, form);
  assert.equal(invalidEmailResult.status, "error");
  assert.equal(invalidEmailResult.errorCode, "VALIDATION_ERROR");
  assert.deepEqual(rateLimitScopes, ["public-booking-ip"]);
  assert.equal(publicOperationLookupCount, lookupsBeforeIpBlock);
  form.set("email", String(invalidEmail));

  rateLimitScopes.length = 0;
  form.set("operationKey", "4b4d5317-6a71-17bc-a7db-d12409d4ef63");
  const invalidOperationKey = await createPublicBookingAction({ status: "idle" }, form);
  assert.equal(invalidOperationKey.status, "error");
  assert.equal(invalidOperationKey.errorCode, "INVALID_OPERATION_KEY");
  assert.match(invalidOperationKey.formError ?? "", /Obnovte stránku/);
  assert.deepEqual(rateLimitScopes, ["public-booking-ip"]);
  assert.equal(publicOperationLookupCount, lookupsBeforeIpBlock);
  form.set("operationKey", "4b4d5317-6a71-47bc-a7db-d12409d4ef63");

  fingerprintMissing = true;
  const rejected = await createPublicBookingAction({ status: "idle" }, form);
  assert.equal(rejected.status, "error");
  assert.equal(rejected.errorCode, "RATE_LIMIT_UNAVAILABLE");
  assert.equal(bookingCreateCount, 1);
  assert.equal(logs.at(-1)?.failureCode, "RATE_LIMIT_FINGERPRINT_UNAVAILABLE");
});
