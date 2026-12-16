"use client";

import { trackMatomoEvent } from "@/features/analytics/matomo";

import { isPublicBookingAvailabilityError } from "./availability-refresh";
import { formatSlotTime, getSlotDateKey, type BookingDayPart } from "./helpers";
import type { BookingEntrySource } from "./types";

type BookingDayPartAction =
  | "Filtr zobrazen"
  | "Část dne změněna"
  | "Bez výsledků"
  | "Čas vybrán podle filtru"
  | "Rezervace odeslána podle filtru"
  | "Dokončení rezervace podle filtru"
  | "Rezervace neúspěšná podle filtru";

const dayPartLabels: Record<BookingDayPart, string> = {
  anytime: "Kdykoliv",
  morning: "Dopoledne",
  afternoon: "Odpoledne",
};

export function trackBookingDayPartEvent(
  action: BookingDayPartAction,
  dayPart: BookingDayPart,
  details: { count?: number; context?: "Doporučení" | "Kalendář" | "Obsazenost" | "Validace" | "Server" } = {},
) {
  const label = dayPartLabels[dayPart];
  const name = details.context ? `${label} | ${details.context}` : label;
  trackMatomoEvent("Rezervace – část dne", action, name, details.count);
}

export const bookingEntrySourceLabels: Record<BookingEntrySource, string> = {
  service_detail: "Detail služby",
  service_catalog: "Katalog služeb",
  price_list: "Ceník",
  homepage: "Úvodní stránka",
  voucher: "Dárkové poukazy",
  contact: "Kontakt",
  studio: "Studio",
  faq: "Časté otázky",
  about: "O mně",
  privacy_policy: "Ochrana osobních údajů",
  terms_and_conditions: "Obchodní podmínky",
  cancellation_policy: "Storno podmínky",
  cancellation_unavailable: "Nedostupný storno formulář",
  cancellation: "Návrat ze storna",
  direct_booking: "Vstup bez uvedeného zdroje",
  other: "Ostatní vstupy",
};

export function isBookingTermConflictErrorCode(errorCode?: string, suggestedStep?: number) {
  return isPublicBookingAvailabilityError(errorCode, suggestedStep);
}

export function shouldTrackBookingDateSelection(
  lastTrackedDateKey: string | null,
  nextDateKey: string,
) {
  return Boolean(nextDateKey && nextDateKey !== lastTrackedDateKey);
}

export function formatAvailableTimesMatomoName(serviceSlug: string, dateKey: string, durationMinutes?: number) {
  const base = `${getSafeBookingServiceSlug(serviceSlug)} | ${/^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : "unknown-date"}`;
  return Number.isSafeInteger(durationMinutes) && (durationMinutes ?? 0) > 0 ? `${base} | ${durationMinutes}min` : base;
}

export function getAvailableTimesSetKey(serviceSlug: string, dateKey: string, slots: readonly SlotWithCanonicalKey[]) {
  return `${getSafeBookingServiceSlug(serviceSlug)}|${dateKey}|${slots.map((slot) => slot.key).join(",")}`;
}

export function shouldTrackAvailableTimesSelection(lastKey: string | null, nextKey: string) {
  return Boolean(nextKey && nextKey !== lastKey);
}

export function shouldTrackBookingTimeSelection(
  lastTrackedSlotKey: string | null,
  nextSlotKey: string,
) {
  return Boolean(nextSlotKey && nextSlotKey !== lastTrackedSlotKey);
}

type SlotWithCanonicalKey = {
  key: string;
};

function getSafeBookingServiceSlug(serviceSlug: string) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(serviceSlug)
    ? serviceSlug
    : "unknown-service";
}

/**
 * Klíč reprezentuje konkrétní sadu, kterou UI nabídlo. Canonical `key` je
 * stejná identita jako při výběru času, ne pouhá shoda data nebo času.
 */
export function getSuggestedSlotsDisplayKey(
  serviceSlug: string,
  suggestedSlots: readonly SlotWithCanonicalKey[],
) {
  if (suggestedSlots.length === 0) {
    return "";
  }

  return `${getSafeBookingServiceSlug(serviceSlug)}:${suggestedSlots.map((slot) => slot.key).join(",")}`;
}

/** Vrátí jen karty, které jsou v aktuálním responzivním zobrazení viditelné. */
export function getVisibleSuggestedSlots<T>(suggestedSlots: readonly T[], visibleLimit: number) {
  return suggestedSlots.slice(0, visibleLimit);
}

export function formatSuggestedSlotsDisplayedMatomoName(serviceSlug: string) {
  return getSafeBookingServiceSlug(serviceSlug);
}

export function formatUnavailableServiceMatomoName(serviceSlug: string) {
  return getSafeBookingServiceSlug(serviceSlug);
}

export function shouldTrackSuggestedSlotsDisplay(
  lastTrackedDisplayKey: string | null,
  nextDisplayKey: string,
) {
  return Boolean(nextDisplayKey && nextDisplayKey !== lastTrackedDisplayKey);
}

export function shouldTrackUnavailableService(input: {
  lastTrackedServiceId: string | null;
  selectedServiceId: string;
  hasSelectableTimeOptions: boolean;
  isRestoringDraft: boolean;
  isRefreshingCatalog: boolean;
}) {
  return Boolean(
    input.selectedServiceId
    && !input.hasSelectableTimeOptions
    && !input.isRestoringDraft
    && !input.isRefreshingCatalog
    && input.lastTrackedServiceId !== input.selectedServiceId,
  );
}

/** Vrací 1-based pořadí pouze pro shodu canonical klíče doporučeného slotu. */
export function getSuggestedSlotPosition(
  selectedSlot: SlotWithCanonicalKey,
  suggestedSlots: readonly SlotWithCanonicalKey[],
) {
  const index = suggestedSlots.findIndex((slot) => slot.key === selectedSlot.key);
  return index === -1 ? null : index + 1;
}

export function formatSuggestedSlotSelectionMatomoName(
  startsAt: string,
  endsAt: string,
  serviceSlug: string,
  position: number,
  durationMinutes?: number,
) {
  return `${formatBookingMatomoSlotName(startsAt, endsAt, serviceSlug, durationMinutes)} | pozice ${position}`;
}

/**
 * Neosobní název Matomo události: termín se formátuje přímo v Europe/Prague,
 * aby převod na UTC nemohl posunout den ani hodinu rezervace.
 */
export function formatBookingMatomoSlotName(
  startsAt: string,
  endsAt: string,
  serviceSlug: string,
  durationMinutes?: number,
) {
  const safeServiceSlug = getSafeBookingServiceSlug(serviceSlug);
  const base = `${getSlotDateKey(startsAt)} | ${formatSlotTime(startsAt)}–${formatSlotTime(endsAt)} | ${safeServiceSlug}`;
  return Number.isSafeInteger(durationMinutes) && (durationMinutes ?? 0) > 0 ? `${base} | ${durationMinutes}min` : base;
}

export function shouldTrackBookingServiceSelectedForPrefill(isPrefilledSelection: boolean) {
  return !isPrefilledSelection;
}
