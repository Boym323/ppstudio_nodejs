"use server";

import { logSafeServerError } from "@/lib/logging/server-error";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { randomUUID } from "node:crypto";

import { type ManagePublicBookingActionState } from "@/features/booking/actions/manage-public-booking-action-state";
import { formatBookingManagementEventName, sendBookingManagementEvent } from "@/features/analytics/booking-management-events";
import {
  bookingRescheduleErrorCodes,
  BookingRescheduleError,
} from "@/features/booking/lib/booking-rescheduling";
import {
  getPublicBookingManagementPageState,
  getPublicBookingManagementEventContext,
  issuePublicCancellationUrlByManageToken,
  reschedulePublicBookingByToken,
} from "@/features/booking/lib/booking-management";
import { sendOwnerSystemErrorPushover } from "@/lib/notifications/pushover";

const availabilityRefreshMessage =
  "Tento termín byl mezitím obsazen. Nabídku jsme aktualizovali, vyberte prosím jiný čas.";

function readFormString(formData: FormData, key: string) {
  const value = formData.get(key);

  return typeof value === "string" ? value : "";
}

function revalidateBookingPaths(bookingId: string) {
  revalidatePath("/admin");
  revalidatePath("/admin/rezervace");
  revalidatePath(`/admin/rezervace/${bookingId}`);
  revalidatePath("/admin/provoz");
  revalidatePath("/admin/provoz/rezervace");
  revalidatePath(`/admin/provoz/rezervace/${bookingId}`);
}

export async function refreshPublicBookingManagementAction(token: string) {
  return getPublicBookingManagementPageState(token);
}

export async function trackPublicBookingManagementEvent(
  token: string,
  event: "opened" | "submitted" | "date-selected" | "time-selected",
  selectedValue?: string,
) {
  try {
    const startsAt = await getPublicBookingManagementEventContext(token);
    if (!startsAt) return;

    if (event === "date-selected" || event === "time-selected") {
      const isValidValue = event === "date-selected"
        ? /^\d{4}-\d{2}-\d{2}$/.test(selectedValue ?? "")
        : /^\d{2}:\d{2}\s*–\s*\d{2}:\d{2}$/.test(selectedValue ?? "");
      if (!isValidValue) return;

      await sendBookingManagementEvent({
        category: "Správa rezervace",
        action: event === "date-selected" ? "Datum vybráno" : "Čas vybrán",
        name: selectedValue!,
      });
      return;
    }

    await sendBookingManagementEvent({
      category: "Správa rezervace",
      action: event === "opened" ? "Změna termínu otevřena" : "Změna termínu odeslána",
      name: formatBookingManagementEventName(new Date(startsAt)),
    });
  } catch {
    // Chyba analytické větve nesmí blokovat správu rezervace ani logovat token.
  }
}

export async function managePublicBookingAction(
  _previousState: ManagePublicBookingActionState,
  formData: FormData,
): Promise<ManagePublicBookingActionState> {
  const token = readFormString(formData, "token").trim();
  const slotId = readFormString(formData, "slotId").trim();
  const newStartAt = readFormString(formData, "newStartAt").trim();
  const expectedUpdatedAt = readFormString(formData, "expectedUpdatedAt").trim();

  if (!token) {
    return {
      status: "error",
      formError: "Odkaz pro správu rezervace je neplatný.",
    };
  }

  if (!slotId || !newStartAt) {
    return {
      status: "error",
      formError: "Vyberte prosím nový termín a potvrďte změnu.",
      fieldErrors: {
        slotId: "Vyberte prosím nový termín.",
      },
    };
  }

  if (!expectedUpdatedAt) {
    return {
      status: "error",
      formError: "Rezervace se mezitím změnila. Obnovte prosím stránku.",
    };
  }

  void trackPublicBookingManagementEvent(token, "submitted");

  try {
    const result = await reschedulePublicBookingByToken({
      token,
      slotId,
      newStartAt,
      expectedUpdatedAt,
    });

    if (result.status !== "rescheduled") {
      return {
        status: "error",
        formError: result.message,
      };
    }

    revalidateBookingPaths(result.bookingId);

    return {
      status: "success",
      result,
    };
  } catch (error) {
    if (error instanceof BookingRescheduleError) {
      return {
        status: "error",
        errorCode: error.code,
        availabilityErrorId:
          error.code === bookingRescheduleErrorCodes.slotUnavailable
          || error.code === bookingRescheduleErrorCodes.slotNotAllowed
          || error.code === bookingRescheduleErrorCodes.slotTooShort
          || error.code === bookingRescheduleErrorCodes.conflict
          || error.code === bookingRescheduleErrorCodes.concurrentModification
            ? randomUUID()
            : undefined,
        formError:
          error.code === bookingRescheduleErrorCodes.slotUnavailable
          || error.code === bookingRescheduleErrorCodes.slotNotAllowed
          || error.code === bookingRescheduleErrorCodes.slotTooShort
          || error.code === bookingRescheduleErrorCodes.conflict
          || error.code === bookingRescheduleErrorCodes.concurrentModification
            ? availabilityRefreshMessage
            : error.message,
        fieldErrors:
          error.code === bookingRescheduleErrorCodes.slotUnavailable
          || error.code === bookingRescheduleErrorCodes.slotNotAllowed
          || error.code === bookingRescheduleErrorCodes.slotTooShort
          || error.code === bookingRescheduleErrorCodes.conflict
          || error.code === bookingRescheduleErrorCodes.sameTerm
            ? {
                slotId: error.message,
              }
            : undefined,
      };
    }

    await logSafeServerError("Failed to reschedule booking via self-service flow", error);

    await sendOwnerSystemErrorPushover({
      title: "PP Studio - systemova chyba",
      message: "Self-service presun rezervace selhal neocekavanou chybou.",
      context: {
        contextId: slotId || "public-manage-reschedule",
        slotId: slotId || null,
      },
      error,
    });

    return {
      status: "error",
      formError: "Změnu termínu se teď nepodařilo uložit. Zkuste to prosím znovu.",
    };
  }
}

export async function startPublicBookingCancellationAction(formData: FormData) {
  const token = readFormString(formData, "token").trim();

  if (!token) {
    redirect("/rezervace?source=cancellation_unavailable");
  }

  const result = await issuePublicCancellationUrlByManageToken(token);

  if (result.status !== "issued") {
    redirect("/rezervace?source=cancellation_unavailable");
  }

  redirect(result.cancellationUrl);
}
