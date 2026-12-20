"use server";

import { type CancelPublicBookingActionState } from "@/features/booking/actions/cancel-public-booking-action-state";
import { sendBookingManagementEvent, formatBookingManagementEventName } from "@/features/analytics/booking-management-events";
import { cancelPublicBookingByToken, getPublicCancellationPageState } from "@/features/booking/lib/booking-cancellation";

function readFormString(formData: FormData, key: string) {
  const value = formData.get(key);

  return typeof value === "string" ? value : "";
}

export async function trackPublicCancellationEvent(token: string, phase: "opened" | "submitted") {
  try {
    const state = await getPublicCancellationPageState(token);
    if (state.status !== "ready" || !state.scheduledStartsAt) return;

    await sendBookingManagementEvent({
      category: "Rezervace",
      action: phase === "opened" ? "Storno otevřeno" : "Storno odesláno",
      name: formatBookingManagementEventName(new Date(state.scheduledStartsAt)),
    });
  } catch {
    // Chyba analytického načtení nesmí blokovat storno ani vytvářet diagnostický únik tokenu.
  }
}

export async function cancelPublicBookingAction(
  _previousState: CancelPublicBookingActionState,
  formData: FormData,
): Promise<CancelPublicBookingActionState> {
  const token = readFormString(formData, "token").trim();

  if (!token) {
    return {
      status: "error",
      formError: "Storno odkaz je neplatný.",
    };
  }

  void trackPublicCancellationEvent(token, "submitted");

  const result = await cancelPublicBookingByToken(token);

  if (result.status !== "cancelled") {
    return {
      status: "error",
      formError: result.message,
    };
  }

  return {
    status: "success",
    result,
  };
}
