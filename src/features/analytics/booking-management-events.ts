import "server-only";

export type BookingManagementEvent = {
  category: "Rezervace" | "Správa rezervace";
  action:
    | "Storno otevřeno"
    | "Storno odesláno"
    | "Storno dokončeno"
    | "Změna termínu otevřena"
    | "Změna termínu odeslána"
    | "Změna termínu dokončena"
    | "Datum vybráno"
    | "Čas vybrán";
  name: string;
};

const MATOMO_TIMEOUT_MS = 350;
const STATIC_ACTION_URL = "https://ppstudio.cz/_analytics/booking-management";

function isSafeBookingEventName(event: BookingManagementEvent) {
  if (event.action === "Datum vybráno") return /^\d{4}-\d{2}-\d{2}$/.test(event.name);
  if (event.action === "Čas vybrán") return /^\d{2}:\d{2}\s*–\s*\d{2}:\d{2}$/.test(event.name);
  return /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/.test(event.name);
}

export function formatBookingManagementEventName(startsAt: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Europe/Prague",
  }).formatToParts(startsAt);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("day")}.${value("month")}.${value("year")} ${value("hour")}:${value("minute")}`;
}

export function buildBookingManagementTrackingBody(event: BookingManagementEvent, siteId: string) {
  const body = new URLSearchParams({
    idsite: siteId,
    rec: "1",
    ca: "1",
    e_c: event.category,
    e_a: event.action,
    e_n: event.name,
    url: STATIC_ACTION_URL,
  });

  return body.toString();
}

export async function sendBookingManagementEvent(
  event: BookingManagementEvent,
  options: {
    enabled?: boolean;
    matomoUrl?: string;
    siteId?: string;
    fetchImpl?: typeof fetch;
  } = {},
) {
  const enabled = options.enabled ?? process.env.NEXT_PUBLIC_MATOMO_ENABLED === "true";
  const matomoUrl = options.matomoUrl ?? process.env.NEXT_PUBLIC_MATOMO_URL;
  const siteId = options.siteId ?? process.env.NEXT_PUBLIC_MATOMO_SITE_ID;
  const fetchImpl = options.fetchImpl ?? fetch;

  if (process.env.NODE_ENV === "test" && !options.fetchImpl) return;
  if (!enabled || !matomoUrl || !siteId || !isSafeBookingEventName(event)) return;

  const endpoint = `${matomoUrl.replace(/\/+$/, "")}/matomo.php`;

  try {
    await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: buildBookingManagementTrackingBody(event, siteId),
      signal: AbortSignal.timeout(MATOMO_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    // Analytika nesmí zasahovat do rezervace; nezapisujeme URL ani event payload do logu.
  }
}
