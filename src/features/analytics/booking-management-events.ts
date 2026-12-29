import "server-only";

import { cookies } from "next/headers";
import { logSafeServerError } from "@/lib/logging/server-error";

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
const MATOMO_LOG_INTERVAL_MS = 60_000;
const STATIC_ACTION_URL = "https://ppstudio.cz/_analytics/booking-management";

type MatomoFailure = "http" | "timeout" | "network";
const failureLogState: Partial<Record<MatomoFailure, { lastLoggedAt: number; suppressed: number }>> = {};

async function logMatomoFailure(failure: MatomoFailure, status?: number) {
  const now = Date.now();
  const previous = failureLogState[failure];
  if (previous && now - previous.lastLoggedAt < MATOMO_LOG_INTERVAL_MS) {
    previous.suppressed += 1;
    return;
  }

  failureLogState[failure] = { lastLoggedAt: now, suppressed: 0 };
  try {
    await logSafeServerError("Matomo booking management transport failed", new Error("Matomo transport failure"), {
      failure,
      ...(status === undefined ? {} : { status }),
      suppressed: previous?.suppressed ?? 0,
    });
  } catch {
    // Ani selhání diagnostiky nesmí ovlivnit správu rezervace.
  }
}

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

export function buildBookingManagementTrackingBody(
  event: BookingManagementEvent,
  siteId: string,
  visitorId?: string,
) {
  const body = new URLSearchParams({
    idsite: siteId,
    rec: "1",
    ca: "1",
    e_c: event.category,
    e_a: event.action,
    e_n: event.name,
    url: STATIC_ACTION_URL,
  });
  if (visitorId && /^[a-f0-9]{16}$/i.test(visitorId)) body.set("_id", visitorId);

  return body.toString();
}

async function getRequestVisitorIdentity(siteId: string) {
  try {
    const cookieStore = await cookies();
    if (cookieStore.has("mtm_consent_removed")) return { optedOut: true as const };

    const prefix = `_pk_id.${siteId}.`;
    const visitorCookie = cookieStore.getAll().find((cookie) => cookie.name.startsWith(prefix));
    const visitorId = visitorCookie?.value.split(".", 1)[0];
    return {
      optedOut: false as const,
      ...(visitorId && /^[a-f0-9]{16}$/i.test(visitorId) ? { visitorId } : {}),
    };
  } catch {
    // Server tracking may run outside a request context; keep the existing stateless behavior.
    return { optedOut: false as const };
  }
}

export async function sendBookingManagementEvent(
  event: BookingManagementEvent,
  options: {
    enabled?: boolean;
    matomoUrl?: string;
    siteId?: string;
    fetchImpl?: typeof fetch;
    visitorId?: string;
  } = {},
) {
  const enabled = options.enabled ?? process.env.NEXT_PUBLIC_MATOMO_ENABLED === "true";
  const matomoUrl = options.matomoUrl ?? process.env.NEXT_PUBLIC_MATOMO_URL;
  const siteId = options.siteId ?? process.env.NEXT_PUBLIC_MATOMO_SITE_ID;
  const fetchImpl = options.fetchImpl ?? fetch;

  if (process.env.NEXT_PUBLIC_PPSTUDIO_E2E_ANALYTICS_STUB === "true") return;
  if (process.env.NODE_ENV === "test" && !options.fetchImpl) return;
  if (!enabled || !matomoUrl || !siteId || !isSafeBookingEventName(event)) return;

  const requestIdentity = options.visitorId === undefined && process.env.NODE_ENV !== "test"
    ? await getRequestVisitorIdentity(siteId)
    : { optedOut: false as const, ...(options.visitorId === undefined ? {} : { visitorId: options.visitorId }) };
  if (requestIdentity.optedOut) return;

  const endpoint = `${matomoUrl.replace(/\/+$/, "")}/matomo.php`;
  const signal = AbortSignal.timeout(MATOMO_TIMEOUT_MS);

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: buildBookingManagementTrackingBody(event, siteId, requestIdentity.visitorId),
      signal,
      cache: "no-store",
    });
    // HTTP úspěch potvrzuje pouze transport, nikoli uložení události v Matomo.
    if (!response.ok) await logMatomoFailure("http", response.status);
  } catch {
    await logMatomoFailure(signal.aborted ? "timeout" : "network");
  }
}
