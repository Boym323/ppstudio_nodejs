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
  let bookingCreateCount = 0;
  const failure = new Error("syntetická chyba úklidu");
  const confirmation = { bookingId: "booking-test" };
  const errorLog = t.mock.method(console, "error", () => {});
  mock.module("next/headers", { namedExports: { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) } });
  mock.module("@/lib/prisma", { namedExports: { prisma: { bookingSubmissionLog: { create: async ({ data }: { data: typeof logs[number] }) => { logs.push(data); } } } } });
  mock.module("@/lib/security/atomic-rate-limit", { namedExports: {
    consumeAtomicRateLimit: async () => fingerprintMissing
      ? ({ allowed: false, attempts: 0, failure: "fingerprint-unavailable" as const })
      : ({ allowed: true, attempts: 1, reservationId: "rate-limit-test" }),
    releaseAtomicRateLimitReservation: async () => { throw failure; },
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
  for (const [key, value] of Object.entries({ serviceId: "service", slotId: "slot", startsAt: "2026-12-20T10:00:00Z", fullName: "Test Klientka", email: "test@example.com" })) form.set(key, value);

  const result = await createPublicBookingAction({ status: "idle" }, form);
  assert.equal(result.status, "success");
  assert.deepEqual(result.confirmation, confirmation);
  assert.deepEqual(logs.map(({ outcome, bookingId }) => ({ outcome, bookingId })), [{ outcome: "SUCCESS", bookingId: "booking-test" }]);
  assert.equal(logs[0]?.emailAddress, "test@example.com");
  assert.ok(errorLog.mock.calls.some((call) =>
    call.arguments[0] === "Failed to release public booking email rate limit reservation after booking creation"
    && (call.arguments[1] as { errorType?: string }).errorType === "Error"));
  fingerprintMissing = true;
  const rejected = await createPublicBookingAction({ status: "idle" }, form);
  assert.equal(rejected.status, "error");
  assert.equal(rejected.errorCode, "RATE_LIMIT_UNAVAILABLE");
  assert.equal(bookingCreateCount, 1);
  assert.equal(logs.at(-1)?.failureCode, "RATE_LIMIT_FINGERPRINT_UNAVAILABLE");
});
