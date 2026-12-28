import assert from "node:assert/strict";
import { mock, test } from "node:test";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/ppstudio_test";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-characters";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";

test("veřejné ověření voucheru nečte voucher bez důvěryhodné klientské IP", async () => {
  const attempts: Array<{ auditOutcome: string; code: string }> = [];
  mock.module("next/headers", { namedExports: { headers: async () => new Headers() } });
  mock.module("@/features/vouchers/lib/voucher-validation", {
    namedExports: { validateVoucherForBookingInput: async () => { throw new Error("voucher lookup must not run"); } },
  });
  mock.module("@/features/vouchers/lib/voucher-public-verification-rate-limit", {
    namedExports: {
      getVoucherPublicVerificationMetadata: () => ({ ipAddress: undefined, userAgent: "synthetic-agent" }),
      consumeVoucherPublicVerificationRateLimit: async () => ({ allowed: false, attempts: 0, failure: "fingerprint-unavailable" }),
      releaseVoucherPublicVerificationReservation: async () => {},
      publicVoucherVerificationSources: { publicBooking: "PUBLIC_BOOKING" },
      writeVoucherPublicVerificationAttemptLog: async ({ auditOutcome, code }: { auditOutcome: string; code: string }) => { attempts.push({ auditOutcome, code }); },
    },
  });
  mock.module("@/features/booking/lib/public-booking-voucher-presentation", {
    namedExports: { toPublicBookingVoucherValidationSuccess: () => { throw new Error("success presentation must not run"); } },
  });
  const { validatePublicBookingVoucherAction } = await import("./validate-public-booking-voucher");

  const result = await validatePublicBookingVoucherAction({ code: "SYNTHETICCODE", serviceId: "synthetic-service" });
  assert.deepEqual(result, { ok: false, reason: "RATE_LIMIT_UNAVAILABLE" });
  assert.deepEqual(attempts, [{ auditOutcome: "FINGERPRINT_UNAVAILABLE", code: "SYNTHETICCODE" }]);
});
