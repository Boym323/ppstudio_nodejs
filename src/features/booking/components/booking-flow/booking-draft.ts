import { createIdempotencyKey } from "@/lib/idempotency-key";

const STORAGE_KEY = "ppstudio:booking-draft:v1";
export const BOOKING_DRAFT_TTL_MS = 30 * 60 * 1000;

// Rate-limit responses can happen before the operation lookup and cannot rule out an earlier commit.
const DEFINITIVE_NO_BOOKING_ERROR_CODES = new Set([
  "VALIDATION_ERROR",
  "INVALID_OPERATION_KEY",
  "SERVICE_UNAVAILABLE",
  "SLOT_UNAVAILABLE",
  "SLOT_NOT_ALLOWED",
  "SLOT_TOO_SHORT",
  "SLOT_ALREADY_BOOKED_BY_CLIENT",
  "VOUCHER_INVALID",
  "BOOKING_CONFLICT",
]);

export function shouldKeepBookingSubmissionPending(
  submissionPending: boolean,
  serverStatus: "idle" | "error" | "success" | "replayed",
  errorCode?: string,
) {
  return submissionPending
    && !(serverStatus === "error" && DEFINITIVE_NO_BOOKING_ERROR_CODES.has(errorCode ?? ""));
}

export type BookingDraft = {
  operationKey: string;
  submissionPending: boolean;
  requiresNewRequest?: boolean;
  entryServiceSlug: string;
  serviceId: string;
  timeOptionKey: string;
  fullName: string;
  email: string;
  phone: string;
};

export function clearBookingDraft() {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Soukromý režim nebo zakázané úložiště nesmí blokovat rezervaci.
  }
}

export function readBookingDraft(now = Date.now()): BookingDraft | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (
      !value || value.version !== 1
      || typeof value.savedAt !== "number" || !Number.isFinite(value.savedAt)
      || value.savedAt > now || now - value.savedAt >= BOOKING_DRAFT_TTL_MS
      || typeof value.entryServiceSlug !== "string" || value.entryServiceSlug.length > 256
      || typeof value.serviceId !== "string" || value.serviceId.length > 64
      || typeof value.timeOptionKey !== "string" || value.timeOptionKey.length > 256
      || typeof value.fullName !== "string" || value.fullName.length > 120
      || typeof value.email !== "string" || value.email.length > 254
      || typeof value.phone !== "string" || value.phone.length > 32
    ) {
      clearBookingDraft();
      return null;
    }
    return {
      operationKey: typeof value.operationKey === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.operationKey)
        ? value.operationKey : createIdempotencyKey(),
      submissionPending: value.submissionPending === true,
      ...(value.requiresNewRequest === true ? { requiresNewRequest: true } : {}),
      entryServiceSlug: value.entryServiceSlug,
      serviceId: value.serviceId, timeOptionKey: value.timeOptionKey,
      fullName: value.fullName, email: value.email, phone: value.phone,
    };
  } catch {
    clearBookingDraft();
    return null;
  }
}

export function saveBookingDraft(draft: BookingDraft, now = Date.now()) {
  try {
    if (!draft.submissionPending && !draft.serviceId && !draft.fullName && !draft.email && !draft.phone) {
      clearBookingDraft();
      return;
    }
    // Výslovný výčet brání uložení poznámky, voucheru či dalších polí formuláře.
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
      version: 1, savedAt: now,
      operationKey: draft.operationKey,
      submissionPending: draft.submissionPending,
      requiresNewRequest: draft.requiresNewRequest === true,
      entryServiceSlug: draft.entryServiceSlug,
      serviceId: draft.serviceId, timeOptionKey: draft.timeOptionKey,
      // Příliš dlouhý kontakt nesmí při obnově zahodit i klíč odeslání.
      fullName: draft.fullName.trim().length <= 120 ? draft.fullName.trim() : "",
      email: draft.email.length <= 254 ? draft.email : "",
      phone: draft.phone.trim().length <= 32 ? draft.phone.trim() : "",
    }));
  } catch {
    // Ukládání konceptu je nepovinné, formulář musí fungovat i bez něj.
  }
}

export const BOOKING_DRAFT_RESTORE_TIMEOUT_MS = 5_000;

/** Dokončí obnovu právě jednou; po timeoutu či unmountu ignoruje pozdní výsledek. */
export function restoreBookingDraftCatalog<T>(
  refresh: () => Promise<T>,
  complete: (catalog: T | null) => void,
) {
  let settled = false;
  const finish = (catalog: T | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    complete(catalog);
  };
  const timeout = setTimeout(() => finish(null), BOOKING_DRAFT_RESTORE_TIMEOUT_MS);
  void Promise.resolve().then(refresh).then(finish, () => finish(null));
  return () => {
    settled = true;
    clearTimeout(timeout);
  };
}
