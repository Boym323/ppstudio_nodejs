import { BookingStatus } from "@/generated/prisma/browser";

import { sendOwnerBookingPushover } from "@/lib/notifications/pushover";
import { logSafeServerError } from "@/lib/logging/server-error";

export function dispatchBookingStatusNotificationNonBlocking(input: {
  type: "BOOKING_CONFIRMED" | "BOOKING_CANCELLED";
  bookingId: string;
  sourceLabel?: string;
}, dispatcher: typeof sendOwnerBookingPushover = sendOwnerBookingPushover) {
  void dispatcher(input).catch(async (error) => {
    await logSafeServerError("Owner booking Pushover dispatch failed in updateBookingStatusAction", error, {
      bookingId: input.bookingId,
      targetStatus: input.type === "BOOKING_CONFIRMED" ? BookingStatus.CONFIRMED : BookingStatus.CANCELLED,
    });
  });
}
