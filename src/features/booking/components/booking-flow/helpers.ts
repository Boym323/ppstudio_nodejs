import { regexes } from "zod/v4/core";
import type { PublicBookingCatalog } from "@/features/booking/lib/booking-public";
import {
  CLIENT_PHONE_FORMAT_MESSAGE,
  isValidClientPhoneInput,
} from "@/features/booking/lib/client-phone";
import type { TimeSlotOption } from "@/features/booking/lib/booking-time-slots";

import type { ContactFieldKey } from "./types";

export const stepLabels = [
  "Služba",
  "Termín",
  "Kontakt",
  "Souhrn",
] as const;

export const EMPTY_TIME_SLOTS: TimeSlotOption[] = [];
export const WEEKDAY_LABELS = ["Po", "Út", "St", "Čt", "Pá", "So", "Ne"] as const;
export const slotDateKeyFormatter = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "Europe/Prague",
});
const slotHourFormatter = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  hourCycle: "h23",
  timeZone: "Europe/Prague",
});
export const calendarGridColumnsStyle = {
  gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
} as const;

export function getCalendarCells(monthKey: string): Array<string | null> {
  if (!monthKey) {
    return [];
  }

  const [yearLabel, monthLabel] = monthKey.split("-");
  const year = Number(yearLabel);
  const month = Number(monthLabel);

  if (!year || !month) {
    return [];
  }

  const daysInMonth = new Date(Date.UTC(year, month, 0, 12)).getUTCDate();
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1, 12)).getUTCDay();
  const leadingPlaceholders = (firstWeekday + 6) % 7;
  const cells: Array<string | null> = Array.from({ length: leadingPlaceholders }, () => null);

  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push(`${yearLabel}-${monthLabel}-${day.toString().padStart(2, "0")}`);
  }

  const trailingPlaceholders = (7 - (cells.length % 7)) % 7;

  for (let index = 0; index < trailingPlaceholders; index += 1) {
    cells.push(null);
  }

  return cells;
}

export function formatPrice(priceFromCzk: number | null) {
  if (!priceFromCzk) {
    return "Cena na vyžádání";
  }

  return new Intl.NumberFormat("cs-CZ", {
    style: "currency",
    currency: "CZK",
    maximumFractionDigits: 0,
  }).format(priceFromCzk);
}

export function formatSlotDate(startsAt: string) {
  return new Intl.DateTimeFormat("cs-CZ", {
    weekday: "short",
    day: "numeric",
    month: "long",
    timeZone: "Europe/Prague",
  }).format(new Date(startsAt));
}

export function formatSlotTime(value: string) {
  return new Intl.DateTimeFormat("cs-CZ", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Prague",
  }).format(new Date(value));
}

export function getSlotHour(value: string) {
  const parsedValue = new Date(value);

  if (Number.isNaN(parsedValue.getTime())) {
    return null;
  }

  const hour = slotHourFormatter.formatToParts(parsedValue)
    .find((part) => part.type === "hour")?.value;
  const numericHour = Number(hour);

  return Number.isInteger(numericHour) && numericHour >= 0 && numericHour <= 23
    ? numericHour
    : null;
}

export type BookingDayPart = "anytime" | "morning" | "afternoon";

export function matchesDayPart(value: string, dayPart: BookingDayPart) {
  if (dayPart === "anytime") return true;
  const hour = getSlotHour(value);
  if (hour === null) return false;
  return dayPart === "morning" ? hour < 12 : hour >= 12;
}

export function shouldClearSelectedTimeForDate(selectedSlotDateKey: string, nextDateKey: string) {
  return Boolean(selectedSlotDateKey && selectedSlotDateKey !== nextDateKey);
}

export function formatCalendarMonthLabel(monthKey: string) {
  const [year, month] = monthKey.split("-").map((part) => Number(part));

  if (!year || !month) {
    return "";
  }

  return new Intl.DateTimeFormat("cs-CZ", {
    month: "long",
    year: "numeric",
    timeZone: "Europe/Prague",
  }).format(new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)));
}

export function formatDateKeyLabel(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map((part) => Number(part));

  if (!year || !month || !day) {
    return "";
  }

  return new Intl.DateTimeFormat("cs-CZ", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "Europe/Prague",
  }).format(new Date(Date.UTC(year, month - 1, day, 12, 0, 0)));
}

export function getSlotDateKey(value: string) {
  const parsedValue = new Date(value);

  if (Number.isNaN(parsedValue.getTime())) {
    return "";
  }

  let year = "";
  let month = "";
  let day = "";

  for (const part of slotDateKeyFormatter.formatToParts(parsedValue)) {
    if (part.type === "year") {
      year = part.value;
    } else if (part.type === "month") {
      month = part.value;
    } else if (part.type === "day") {
      day = part.value;
    }
  }

  if (!year || !month || !day) {
    return "";
  }

  return `${year}-${month}-${day}`;
}

export function buildSlotAriaLabel(slot: TimeSlotOption) {
  return `Vybrat termín ${formatSlotDate(slot.startsAt)} ${formatSlotTime(slot.startsAt)} (${getSlotDateKey(slot.startsAt)})`;
}

export function getSlotDayNumber(dateKey: string) {
  const dayValue = Number(dateKey.split("-")[2]);

  if (!Number.isInteger(dayValue) || dayValue < 1 || dayValue > 31) {
    return "";
  }

  return String(dayValue);
}

export function formatSlotDuration(startsAt: string, endsAt: string) {
  const durationMinutes = Math.round((new Date(endsAt).getTime() - new Date(startsAt).getTime()) / (1000 * 60));
  const hours = Math.floor(durationMinutes / 60);
  const minutes = durationMinutes % 60;

  if (hours > 0 && minutes > 0) {
    return `${hours} h ${minutes} min`;
  }

  if (hours > 0) {
    return `${hours} h`;
  }

  return `${minutes} min`;
}

export function getSlotDurationMinutes(slot: PublicBookingCatalog["slots"][number]) {
  return (new Date(slot.endsAt).getTime() - new Date(slot.startsAt).getTime()) / (1000 * 60);
}

export function getCategoryKey(categoryName: string) {
  return categoryName.toLocaleLowerCase("cs-CZ");
}

const BOOKING_SECTION_SCROLL_GAP = 16;

export function getBookingStickyOffset() {
  if (typeof document === "undefined") {
    return BOOKING_SECTION_SCROLL_GAP;
  }

  const headerHeight = document
    .querySelector<HTMLElement>(".site-header--booking")
    ?.getBoundingClientRect().height ?? 0;

  return Math.ceil(headerHeight) + BOOKING_SECTION_SCROLL_GAP;
}

export function findInitialSelectedService(
  services: PublicBookingCatalog["services"],
  serviceSlug?: string,
) {
  const normalizedSlug = serviceSlug?.trim();

  if (!normalizedSlug) {
    return undefined;
  }

  return services.find((service) => service.slug === normalizedSlug);
}

export function shouldTrackPrefilledServiceSelectionEvent(
  initialSelectedServiceSlug: string | undefined,
  selectedService: PublicBookingCatalog["services"][number] | undefined,
  isAlreadyTracked: boolean,
) {
  return Boolean(initialSelectedServiceSlug && selectedService && !isAlreadyTracked);
}

function validateFullName(value: string) {
  const trimmed = value.trim();

  if (trimmed.length > 120) {
    return "Jméno je příliš dlouhé.";
  }

  if (trimmed.length === 0) {
    return "Vyplňte prosím jméno a příjmení.";
  }

  if (trimmed.length < 3 || trimmed.replace(/[^\p{L}]/gu, "").length < 2) {
    return "Zadejte celé jméno a příjmení.";
  }

  return undefined;
}

export type ContactFieldErrorReason = "povinné" | "příliš krátké" | "neplatný formát";

export function getContactFieldErrorReason(
  field: ContactFieldKey,
  value: string,
): ContactFieldErrorReason | undefined {
  const trimmed = value.trim();

  if (!trimmed && field !== "phone") {
    return "povinné";
  }

  if (field === "fullName") {
    if (trimmed.length < 3) {
      return "příliš krátké";
    }

    return trimmed.replace(/[^\p{L}]/gu, "").length < 2 ? "neplatný formát" : undefined;
  }

  if (field === "email") {
    return validateEmail(value) === undefined ? undefined : "neplatný formát";
  }

  if (field === "phone") {
    return !trimmed || isValidClientPhoneInput(trimmed) ? undefined : "neplatný formát";
  }

  return undefined;
}

function validateEmail(value: string) {
  const trimmed = value.trim();

  if (value.length > 254) {
    return "E-mail je příliš dlouhý.";
  }

  if (trimmed.length === 0) {
    return "Vyplňte prosím e-mail.";
  }

  if (!regexes.email.test(value)) {
    return "Zadejte platný e-mail.";
  }

  return undefined;
}

function validatePhone(value: string) {
  const trimmed = value.trim();

  if (trimmed.length > 32) {
    return "Telefon je příliš dlouhý.";
  }

  if (!trimmed) {
    return undefined;
  }

  if (!isValidClientPhoneInput(trimmed)) {
    return CLIENT_PHONE_FORMAT_MESSAGE;
  }

  return undefined;
}

export function buildContactFieldErrors(values: Record<ContactFieldKey, string>) {
  return {
    fullName: validateFullName(values.fullName),
    email: validateEmail(values.email),
    phone: validatePhone(values.phone),
  };
}
