import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { BookingActorType, BookingSource, BookingStatus } from "@/generated/prisma/browser";

process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio_test";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.ADMIN_OWNER_PASSWORD ??= "change-me-owner";
process.env.ADMIN_STAFF_EMAIL ??= "staff@example.com";
process.env.ADMIN_STAFF_PASSWORD ??= "change-me-staff";
process.env.EMAIL_DELIVERY_MODE ??= "log";

const transaction = mock.fn(async () => ({
  bookingId: "booking-test", serviceName: "Test", scheduledStartsAt: "2026-06-10T09:00:00.000Z",
  scheduledEndsAt: "2026-06-10T10:00:00.000Z", scheduledAtLabel: "Test", clientName: "Test",
  clientEmail: "client@example.com", manageReservationUrl: "", cancellationUrl: "",
  createdEmailLogIds: ["email-test"], emailDeliveryStatus: "queued", status: "CONFIRMED", manualOverride: false,
}));
const claim = mock.fn(async () => { throw Object.assign(new Error("syntetická chyba"), { code: "P2034" }); });
test("chyba převzetí e-mailu po commitu neopakuje transakci", async () => {
mock.module("@/lib/prisma", { namedExports: { prisma: { $transaction: transaction } } });
mock.module("@/lib/email/delivery", { namedExports: { claimEmailLogForImmediateDelivery: claim, deliverEmailLog: mock.fn() } });
mock.module("@/lib/notifications/pushover", { namedExports: { sendOwnerBookingPushover: mock.fn() } });
const settings = await import("@/lib/site-settings");
mock.module("@/lib/site-settings", { namedExports: { ...settings, getBookingPolicySettings: async () => ({}), getEmailBrandingSettings: async () => ({}), hasCurrentBookingPolicySettings: async () => true } });

  const { createBookingWithEngine } = await import("./engine");
  const result = await createBookingWithEngine({
    serviceId: "service-1", startsAt: "2026-06-10T09:00:00.000Z",
    client: { fullName: "Test Klientka", email: "client@example.com", phone: "+420777111222" },
    source: BookingSource.PHONE, status: BookingStatus.CONFIRMED, isManual: true,
    allowManualOverride: true, actorType: BookingActorType.USER, historyReason: "Test",
    sendClientEmail: true, includeCalendarAttachment: false, deliverEmailImmediately: true, sendAdminNotification: false,
  });
  assert.equal(result.bookingId, "booking-test");
  assert.equal(result.immediateEmailDeliveryStatus, "unknown");
  assert.equal(transaction.mock.callCount(), 1);
  assert.equal(claim.mock.callCount(), 1);
});
