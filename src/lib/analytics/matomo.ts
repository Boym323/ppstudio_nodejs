import "server-only";

import { createHash } from "node:crypto";
import { unstable_cache } from "next/cache";

import { env } from "@/config/env";
import { getPragueLocalDate } from "@/features/booking/lib/booking-local-time";
import { getPublicServiceSitemapEntries } from "@/features/public/lib/public-services";
import { buildSourceRows, mapReferrerTypeLabel } from "./matomo-sources";
import { createMarketingPeriodCache } from "./marketing-period-cache";
import { summarizeMarketingVisits, type MarketingDiagnostics, type MarketingVisit } from "./marketing-diagnostics";
import { getMarketingPeriodRange, MARKETING_METRICS, summarizeMarketingPeriod, summarizeMarketingTotals, type MarketingMetric, type MarketingPeriodDays, type MarketingPeriodRange, type MarketingPeriodReport, type MarketingScopePayload } from "./marketing-period";

export type MatomoVisits = { nb_visits: number };
export type MatomoReferrer = { label: string; nb_visits: number; nb_conversions: number };
export type MatomoCampaign = { label: string; nb_visits: number; nb_conversions: number };
export type MatomoPageUrl = { label: string; nb_hits: number };
export type MatomoGoal = { nb_conversions: number; conversion_rate: number; revenue: number };

export type DashboardAnalyticsSource = {
  label: string;
  visits: number;
  conversions: number;
};

export type MatomoReportingStatus = "ok" | "disabled" | "blocked" | "error";

export type MatomoReportingHealth = {
  status: MatomoReportingStatus;
  message?: string;
};

export type DashboardAnalytics = {
  reportingStatus: "ok" | "partial" | "error";
  reportingMessage?: string;
  bookingGoalAvailable?: boolean;
  bookingEventsAvailable?: boolean;
  bookingPageviewsAvailable?: boolean;
  visitsAvailable?: boolean;
  sourcesAvailable?: boolean;
  sourceDetailsAvailable?: boolean;
  periodLabel: string;
  marketingDiagnostics?: MarketingDiagnostics;
  visits: number;
  conversions: number;
  conversionRate: number | null;
  topSource: string;
  sources: DashboardAnalyticsSource[];
  bookingPageviews: number;
  bookingActivity: {
    started: number;
    service: number;
    term: number;
    contact: number;
    submitted: number;
    created: number;
  };
  availabilityDiagnostics: {
    available: boolean;
    coverageStatus: "active" | "not_measured" | "partial" | "unavailable";
    dateSelected: number | null;
    availabilityOffered: number | null;
    availabilityVisible: number | null;
    timeSelected: number | null;
    dateWithoutTimeRate: number | null;
    visibleWithoutTimeRate: number | null;
    averageOfferedTimes: number | null;
    services: Array<{ service: string; durationMinutes: number | null; averageOfferedTimes: number | null; offeredEvents: number; visibleEvents: number; selectedTimeEvents: number }> | null;
  };
  contactStepQuality: {
    started: number;
    fieldFocus: number;
    fieldInputStarted: number;
    fieldError: number;
    focusRate: number | null;
    inputRate: number | null;
    errorRate: number | null;
  };
};

const BOOKING_GOAL_ID = "1";
const BOOKING_EVENT_CATEGORY = "Rezervace";
// Conservative, visit-scoped heuristic: exclude only the observed Meta/Linux combination.
// A comma is Matomo OR; a semicolon is AND. The provider name itself must be escaped.
const DASHBOARD_TRAFFIC_SEGMENT = `provider!=${encodeURIComponent("Facebook, Inc.")},operatingSystemCode!=LIN`;
const DASHBOARD_ANALYTICS_PERIOD_LABEL = "Dnes";
const MATOMO_REQUEST_TIMEOUT_MS = 2_500;
const MATOMO_REPORT_TIMEOUT_MS = 5_000;
const AVAILABILITY_REPORT_TIMEOUT_MS = 4_500;
const MATOMO_REVALIDATE_SECONDS = 300;
const AVAILABILITY_VISITS_PAGE_SIZE = 200;
const AVAILABILITY_VISITS_MAX_PAGES = 2;
const AVAILABILITY_EVENT_NAMES_PAGE_SIZE = 100;
class MatomoUnavailableReportError extends Error {}
const DEFAULT_DASHBOARD_ANALYTICS: DashboardAnalytics = {
  reportingStatus: "error",
  periodLabel: DASHBOARD_ANALYTICS_PERIOD_LABEL,
  visits: 0,
  conversions: 0,
  conversionRate: null,
  topSource: "",
  sources: [],
  bookingPageviews: 0,
  bookingActivity: {
    started: 0,
    service: 0,
    term: 0,
    contact: 0,
    submitted: 0,
    created: 0,
  },
  availabilityDiagnostics: {
    available: false,
    coverageStatus: "unavailable",
    dateSelected: null,
    availabilityOffered: null,
    availabilityVisible: null,
    timeSelected: null,
    dateWithoutTimeRate: null,
    visibleWithoutTimeRate: null,
    averageOfferedTimes: null,
    services: [],
  },
  contactStepQuality: {
    started: 0,
    fieldFocus: 0,
    fieldInputStarted: 0,
    fieldError: 0,
    focusRate: null,
    inputRate: null,
    errorRate: null,
  },
};

const bookingEventLabels = {
  started: "Rezervace / Rezervace zahájena",
  service: "Rezervace / Služba vybrána",
  term: "Rezervace / Čas vybrán",
  contact: "Rezervace / Kontakt zahájen",
  submitted: "Rezervace / Odeslána rezervace",
  created: "Rezervace / Vytvořena",
} as const;

const bookingFunnelLegacyAliases = {
  started: [],
  service: ["Rezervace / Služba předvyplněna"],
  term: [],
  contact: [],
  submitted: [],
  created: [],
} as const;

const bookingContactQualityLabels = {
  fieldFocus: "Rezervace / Kontakt pole fokus",
  fieldInputStarted: "Rezervace / Kontaktní pole zahájeno",
  fieldError: "Rezervace / Kontakt pole chyba",
} as const;

const availabilityActionAliases = {
  marker: ["Diagnostika výběru termínu aktivní", "Rezervace / Diagnostika výběru termínu aktivní"],
  date: ["Datum vybráno", "Rezervace / Datum vybráno"],
  offered: ["Počet nabídnutých časů", "Rezervace / Počet nabídnutých časů"],
  visible: ["Nabídka časů zobrazena", "Rezervace / Nabídka časů zobrazena"],
  time: ["Čas vybrán", "Rezervace / Čas vybrán"],
} as const;

const unavailableAvailabilityDiagnostics: DashboardAnalytics["availabilityDiagnostics"] = {
  available: false,
  coverageStatus: "unavailable",
  dateSelected: null,
  availabilityOffered: null,
  availabilityVisible: null,
  timeSelected: null,
  dateWithoutTimeRate: null,
  visibleWithoutTimeRate: null,
  averageOfferedTimes: null,
  services: null,
};

type MatomoMethod =
  | "VisitsSummary.get"
  | "Actions.getPageUrls"
  | "Events.getAction"
  | "Events.getNameFromActionId"
  | "Live.getLastVisitsDetails"
  | "Goals.get"
  | "Referrers.getReferrerType"
  | "Referrers.getCampaigns"
  | "Referrers.getSearchEngines"
  | "Referrers.getSocials"
  | "Referrers.getWebsites";

type MatomoApiErrorPayload = {
  result: "error";
  message?: unknown;
};

function getMatomoConfig() {
  if (!env.MATOMO_URL || !env.MATOMO_SITE_ID || !env.MATOMO_AUTH_TOKEN) {
    return null;
  }

  return {
    url: env.MATOMO_URL,
    siteId: env.MATOMO_SITE_ID,
    authToken: env.MATOMO_AUTH_TOKEN,
  };
}

function buildMatomoApiUrl(
  method: MatomoMethod,
  reportDate: string,
  extraSearchParams?: Record<string, string>,
  unfiltered = false,
) {
  const config = getMatomoConfig();

  if (!config) {
    return null;
  }

  try {
    const apiUrl = new URL(config.url);

    if (!apiUrl.pathname.endsWith(".php")) {
      apiUrl.pathname = `${apiUrl.pathname.replace(/\/$/, "")}/index.php`;
    }

    apiUrl.searchParams.set("module", "API");
    apiUrl.searchParams.set("method", method);
    apiUrl.searchParams.set("idSite", config.siteId);
    apiUrl.searchParams.set("period", "day");
    apiUrl.searchParams.set("format", "JSON");
    for (const [key, value] of Object.entries(extraSearchParams ?? {})) {
      apiUrl.searchParams.set(key, value);
    }

    const reportSegment = extraSearchParams?.segment;
    if (!unfiltered) apiUrl.searchParams.set("segment", reportSegment ? `${DASHBOARD_TRAFFIC_SEGMENT};${reportSegment}` : DASHBOARD_TRAFFIC_SEGMENT);
    else if (!reportSegment) apiUrl.searchParams.delete("segment");
    apiUrl.searchParams.set("date", reportDate);
    return apiUrl;
  } catch (error) {
    if (process.env.NODE_ENV === "development") {
      console.warn("Matomo Reporting API URL is invalid.", error);
    }

    return null;
  }
}

function toFiniteNumber(value: unknown) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const numberValue = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numberValue) && numberValue >= 0 ? numberValue : null;
}

function toFinitePercent(value: unknown) {
  if (typeof value !== "string") return toFiniteNumber(value);
  const normalized = value.replace(/\s*%$/, "").trim();
  return toFiniteNumber(/^\d+,\d+$/.test(normalized) ? normalized.replace(",", ".") : normalized);
}

function isMatomoApiErrorPayload(value: unknown): value is MatomoApiErrorPayload {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).result === "string" &&
    (value as Record<string, unknown>).result === "error"
  );
}

function getMatomoErrorMessage(value: unknown) {
  if (!isMatomoApiErrorPayload(value)) {
    return null;
  }

  const message = typeof value.message === "string" ? value.message.trim() : "";
  return message || "Matomo reporting vrátil chybu.";
}

function normalizeVisitsPayload(payload: unknown): MatomoVisits | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }

  const { nb_visits, value } = payload as Record<string, unknown>;
  const visits = toFiniteNumber(nb_visits ?? value);
  return visits !== null && Number.isSafeInteger(visits) ? { nb_visits: visits } : null;
}

function normalizeGoalPayload(payload: unknown): MatomoGoal | null {
  const candidate = Array.isArray(payload)
    ? payload[0]
    : payload && typeof payload === "object"
      ? ((payload as Record<string, unknown>)[BOOKING_GOAL_ID] ?? payload)
      : null;

  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;

  const row = candidate as Record<string, unknown>;
  const conversions = toFiniteNumber(row.nb_conversions);
  const rate = toFinitePercent(row.conversion_rate);
  const revenue = toFiniteNumber(row.revenue);
  if (conversions === null || !Number.isSafeInteger(conversions) || rate === null || rate > 100 || revenue === null) return null;
  return { nb_conversions: conversions, conversion_rate: rate, revenue };
}

async function fetchMatomoJsonRaw(
  method: MatomoMethod,
  reportDate: string,
  extraSearchParams?: Record<string, string>,
  deadlineAt = Date.now() + MATOMO_REQUEST_TIMEOUT_MS,
  unfiltered = false,
) {
  const url = buildMatomoApiUrl(method, reportDate, extraSearchParams, unfiltered);
  const config = getMatomoConfig();
  const requestTimeoutMs = Math.min(MATOMO_REQUEST_TIMEOUT_MS, deadlineAt - Date.now());

  if (!url || !config || requestTimeoutMs <= 0) {
    return null;
  }

  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const request = fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({ token_auth: config.authToken }),
      cache: "no-store",
      signal: controller.signal,
    }).then((response) => {
      if (response.status === 401 || response.status === 403 || response.status === 429) {
        return { result: "error", message: response.status === 429 ? "Too many failed logins" : "Authentication failed" };
      }
      return response.ok ? response.json() : null;
    });
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error("Matomo request timed out."));
        controller.abort();
      }, requestTimeoutMs);
    });
    return await Promise.race([request, timeout]);
  } catch (error) {
    if (process.env.NODE_ENV === "development") {
      console.warn(`Matomo Reporting API request failed for ${method}.`, error);
    }

    return null;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

async function fetchMatomoJson(
  method: MatomoMethod,
  reportDate: string,
  extraSearchParams?: Record<string, string>,
  deadlineAt?: number,
  unfiltered = false,
) {
  const payload = await fetchMatomoJsonRaw(method, reportDate, extraSearchParams, deadlineAt, unfiltered);

  if (getMatomoErrorMessage(payload)) {
    return null;
  }

  return payload;
}

async function fetchEventVisitCount(reportDate: string, fullLabel: string, legacyFullLabels: readonly string[] = []) {
  const labels = new Set([fullLabel, ...legacyFullLabels].flatMap((label) => [
    label,
    label.split(" / ")[1] ?? label,
  ]));
  const actions = [...labels].map((label) => `eventAction==${encodeURIComponent(label)}`).join(",");
  const result = await fetchMatomoJson("VisitsSummary.get", reportDate, {
    columns: "nb_visits",
    segment: `eventCategory==${encodeURIComponent(BOOKING_EVENT_CATEGORY)};${actions}`,
  });
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;

  const { nb_visits, value } = result as Record<string, unknown>;
  const rawCount = nb_visits ?? value;
  if (typeof rawCount !== "number" && (typeof rawCount !== "string" || !rawCount.trim())) return null;
  const count = Number(rawCount);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function hasAvailabilityAction(visit: Record<string, unknown>, aliases: readonly string[]) {
  return Array.isArray(visit.actionDetails) && visit.actionDetails.some((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
    const action = candidate as Record<string, unknown>;
    return action.type === "event"
      && action.eventCategory === BOOKING_EVENT_CATEGORY
      && aliases.includes(String(action.eventAction ?? ""));
  });
}

export async function fetchAvailabilityVisitCounts(
  reportDate = getPragueLocalDate(new Date()),
  deadlineAt = Date.now() + AVAILABILITY_REPORT_TIMEOUT_MS,
): Promise<{
  available: boolean;
  coverageStatus: "active" | "not_measured" | "partial" | "unavailable";
  dateSelected: number | null;
  availabilityOffered: number | null;
  availabilityVisible: number | null;
  timeSelected: number | null;
  dateAndTime: number | null;
  visibleAndTime: number | null;
}> {
  const unavailable = { ...unavailableAvailabilityDiagnostics, dateAndTime: null, visibleAndTime: null };
  const segment = `eventCategory==${encodeURIComponent(BOOKING_EVENT_CATEGORY)}`;
  const summary = normalizeVisitsPayload(await fetchMatomoJson("VisitsSummary.get", reportDate, {
    columns: "nb_visits",
    segment,
  }, deadlineAt));
  if (!summary) return unavailable;
  const expectedVisits = summary.nb_visits;
  if (expectedVisits === 0) {
    return { ...unavailable, coverageStatus: "not_measured" };
  }
  if (expectedVisits > AVAILABILITY_VISITS_PAGE_SIZE * AVAILABILITY_VISITS_MAX_PAGES) {
    return { ...unavailable, coverageStatus: "partial" };
  }
  const pageParams = {
    segment,
    filter_limit: String(AVAILABILITY_VISITS_PAGE_SIZE),
    flat: "0",
    doNotFetchActions: "0",
    showColumns: "idVisit,lastActionTimestamp,actionDetails",
  };
  const firstPage = await fetchMatomoJson("Live.getLastVisitsDetails", reportDate, { ...pageParams, filter_offset: "0" }, deadlineAt);

  const visitIds = new Set<string>();
  const reportDateVisitIds = new Set<string>();
  let markerVisits = 0;
  let dateSelected = 0;
  let availabilityOffered = 0;
  let availabilityVisible = 0;
  let timeSelected = 0;
  let dateAndTime = 0;
  let visibleAndTime = 0;
  let legacyVisitsWithoutMarker = false;

  const processPage = (payload: unknown) => {
    if (!Array.isArray(payload)) return false;
    for (const candidate of payload) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
      const visit = candidate as Record<string, unknown>;
      const id = String(visit.idVisit ?? "");
      const timestamp = toFiniteNumber(visit.lastActionTimestamp);
      if (!/^\d+$/.test(id) || timestamp === null || !Number.isSafeInteger(timestamp)
        || !Array.isArray(visit.actionDetails) || visitIds.has(id)) return false;
      const lastActionAt = new Date(timestamp * 1_000);
      if (Number.isNaN(lastActionAt.getTime())) return false;
      visitIds.add(id);
      if (getPragueLocalDate(lastActionAt) !== reportDate) continue;
      reportDateVisitIds.add(id);
      const hasMarker = hasAvailabilityAction(visit, availabilityActionAliases.marker);
      const hasDate = hasAvailabilityAction(visit, availabilityActionAliases.date);
      const hasOffer = hasAvailabilityAction(visit, availabilityActionAliases.offered);
      const hasVisible = hasAvailabilityAction(visit, availabilityActionAliases.visible);
      const hasTime = hasAvailabilityAction(visit, availabilityActionAliases.time);
      if (hasMarker) markerVisits += 1;
      if (hasDate) dateSelected += 1;
      if (hasOffer) availabilityOffered += 1;
      if (hasVisible) availabilityVisible += 1;
      if (hasTime) timeSelected += 1;
      if (hasDate && hasTime) dateAndTime += 1;
      if (hasVisible && hasTime) visibleAndTime += 1;
      if (!hasMarker && (hasDate || hasOffer || hasVisible || hasTime)) legacyVisitsWithoutMarker = true;
    }
    return true;
  };
  if (!processPage(firstPage)) return { ...unavailable, coverageStatus: "partial" };
  if (reportDateVisitIds.size < expectedVisits && Array.isArray(firstPage) && firstPage.length === AVAILABILITY_VISITS_PAGE_SIZE) {
    const secondPage = await fetchMatomoJson("Live.getLastVisitsDetails", reportDate, {
      ...pageParams,
      filter_offset: String(AVAILABILITY_VISITS_PAGE_SIZE),
    }, deadlineAt);
    if (!processPage(secondPage)) return { ...unavailable, coverageStatus: "partial" };
  }
  if (reportDateVisitIds.size !== expectedVisits) return { ...unavailable, coverageStatus: "partial" };
  if (markerVisits === 0) return { ...unavailable, coverageStatus: "not_measured" };
  if (legacyVisitsWithoutMarker) return { ...unavailable, coverageStatus: "partial" };
  return {
    available: true,
    coverageStatus: "active",
    dateSelected,
    availabilityOffered,
    availabilityVisible,
    timeSelected,
    dateAndTime,
    visibleAndTime,
  };
}

function isPublicServiceSlug(value: string) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

function isMatomoSummaryRow(label: unknown) {
  return label === "Others" || String(label) === "-1";
}

async function fetchAvailabilityServiceBreakdown(reportDate: string, deadlineAt: number) {
  const actions = [
    ...availabilityActionAliases.offered,
    ...availabilityActionAliases.visible,
    ...availabilityActionAliases.time,
  ];
  const actionSegment = [...new Set(actions)].map((action) => `eventAction==${encodeURIComponent(action)}`).join(",");
  const config = getMatomoConfig();
  if (!config) return null;
  const reportScope = {
    idSite: config.siteId,
    period: "day",
    language: "en",
    segment: `eventCategory==${encodeURIComponent(BOOKING_EVENT_CATEGORY)};${actionSegment}`,
  };
  const payload = await fetchMatomoJson("Events.getAction", reportDate, {
    ...reportScope,
    expanded: "1",
    secondaryDimension: "eventName",
    filter_limit: String(AVAILABILITY_EVENT_NAMES_PAGE_SIZE),
  }, deadlineAt);
  if (!Array.isArray(payload)) return null;

  type EventNameRow = { name: string; count: number; average: unknown };
  const completePayload: Array<{ actionRow: Record<string, unknown>; names: EventNameRow[] }> = [];
  for (const candidate of payload) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const actionRow = candidate as Record<string, unknown>;
    if (isMatomoSummaryRow(actionRow.label)) return null;
    const label = String(actionRow.label ?? "");
    if (![...availabilityActionAliases.offered, ...availabilityActionAliases.visible, ...availabilityActionAliases.time].some(action => action === label)) continue;
    const expectedEvents = toFiniteNumber(actionRow.nb_events);
    if (expectedEvents === null || !Number.isSafeInteger(expectedEvents)) return null;
    let firstPage = actionRow.subtable === undefined && expectedEvents === 0 ? [] : actionRow.subtable;
    if (firstPage === undefined && expectedEvents > 0) {
      const subtableId = String(actionRow.idsubdatatable ?? "");
      if (!/^\d+$/.test(subtableId)) return null;
      firstPage = await fetchMatomoJson("Events.getNameFromActionId", reportDate, {
        ...reportScope, idSubtable: subtableId, filter_limit: String(AVAILABILITY_EVENT_NAMES_PAGE_SIZE), filter_offset: "0",
      }, deadlineAt);
    }
    if (!Array.isArray(firstPage) || firstPage.length > AVAILABILITY_EVENT_NAMES_PAGE_SIZE) return null;

    const names: EventNameRow[] = [];
    const seenNames = new Set<string>();
    let actualEvents = 0;
    const appendPage = (rows: unknown[]) => {
      for (const row of rows) {
        if (!row || typeof row !== "object" || Array.isArray(row)) return false;
        const nameRow = row as Record<string, unknown>;
        const name = nameRow.label;
        const count = toFiniteNumber(nameRow.nb_events);
        if (typeof name !== "string" || !name.trim() || isMatomoSummaryRow(name) || seenNames.has(name)
          || count === null || !Number.isSafeInteger(count) || count > expectedEvents - actualEvents) return false;
        seenNames.add(name);
        actualEvents += count;
        names.push({ name, count, average: nameRow.avg_event_value });
      }
      return true;
    };
    if (!appendPage(firstPage)) return null;
    let pageLength = firstPage.length;
    while (actualEvents < expectedEvents && pageLength >= AVAILABILITY_EVENT_NAMES_PAGE_SIZE) {
      const subtableId = String(actionRow.idsubdatatable ?? "");
      if (!/^\d+$/.test(subtableId)) return null;
      const nextPage = await fetchMatomoJson("Events.getNameFromActionId", reportDate, {
        ...reportScope,
        idSubtable: subtableId,
        filter_limit: String(AVAILABILITY_EVENT_NAMES_PAGE_SIZE),
        filter_offset: String(names.length),
      }, deadlineAt);
      if (!Array.isArray(nextPage) || nextPage.length > AVAILABILITY_EVENT_NAMES_PAGE_SIZE || !appendPage(nextPage)) return null;
      pageLength = nextPage.length;
    }
    if (actualEvents !== expectedEvents) return null;
    completePayload.push({ actionRow, names });
  }

  const byService = new Map<string, {
    service: string;
    durationMinutes: number | null;
    offeredEvents: number;
    visibleEvents: number;
    selectedTimeEvents: number;
    averageWeightedTotal: number;
    averageWeight: number;
  }>();
  let averageOfferedTimes: number | null = null;
  for (const { actionRow, names } of completePayload) {
    const action = String(actionRow.label ?? "");
    const actionIndex = availabilityActionAliases.offered.includes(action as typeof availabilityActionAliases.offered[number])
      ? 0
      : availabilityActionAliases.visible.includes(action as typeof availabilityActionAliases.visible[number])
        ? 1
        : availabilityActionAliases.time.includes(action as typeof availabilityActionAliases.time[number]) ? 2 : -1;
    if (actionIndex < 0) continue;
    if (actionIndex === 0 && actionRow.avg_event_value !== undefined) {
      const average = toFiniteNumber(actionRow.avg_event_value);
      if (average === null) return null;
      averageOfferedTimes = Math.round(average * 100) / 100;
    }
    for (const { name, count, average: eventAverage } of names) {
      const match = actionIndex === 2
        ? name.match(/^\d{4}-\d{2}-\d{2} \| \d{2}:\d{2}–\d{2}:\d{2} \| ([a-z0-9]+(?:-[a-z0-9]+)*)(?: \| (\d+)min)?(?: \| pozice \d+)?$/)
        : name.match(/^([a-z0-9]+(?:-[a-z0-9]+)*) \| \d{4}-\d{2}-\d{2}(?: \| (\d+)min)?$/);
      const service = match?.[1];
      const durationMinutes = match?.[2] ? Number(match[2]) : null;
      if (!service || !isPublicServiceSlug(service)) continue;
      if (durationMinutes !== null && (!Number.isSafeInteger(durationMinutes) || durationMinutes <= 0)) return null;
      const key = `${service}|${durationMinutes ?? "unknown"}`;
      const values = byService.get(key) ?? {
        service, durationMinutes, offeredEvents: 0, visibleEvents: 0, selectedTimeEvents: 0,
        averageWeightedTotal: 0, averageWeight: 0,
      };
      if (actionIndex === 0) {
        values.offeredEvents += count;
        const average = toFiniteNumber(eventAverage);
        if (average !== null && count > 0) {
          values.averageWeightedTotal += average * count;
          values.averageWeight += count;
        }
      } else if (actionIndex === 1) values.visibleEvents += count;
      else values.selectedTimeEvents += count;
      byService.set(key, values);
    }
  }
  return {
    averageOfferedTimes,
    services: [...byService.values()]
      .map(({ service, durationMinutes, offeredEvents, visibleEvents, selectedTimeEvents, averageWeightedTotal, averageWeight }) => ({
        service,
        durationMinutes,
        averageOfferedTimes: averageWeight > 0 ? Math.round((averageWeightedTotal / averageWeight) * 100) / 100 : null,
        offeredEvents,
        visibleEvents,
        selectedTimeEvents,
      }))
      .sort((left, right) => left.service.localeCompare(right.service) || (left.durationMinutes ?? 0) - (right.durationMinutes ?? 0)),
  };
}

export async function fetchVisits(reportDate: string): Promise<MatomoVisits | null> {
  return normalizeVisitsPayload(await fetchMatomoJson("VisitsSummary.get", reportDate));
}

export async function fetchBookingGoal(reportDate: string): Promise<MatomoGoal | null> {
  const payload = await fetchMatomoJson("Goals.get", reportDate, { idGoal: BOOKING_GOAL_ID });
  return payload === null ? null : normalizeGoalPayload(payload);
}

export async function fetchPageUrls(reportDate: string): Promise<MatomoPageUrl[] | null> {
  const payload = await fetchMatomoJson("Actions.getPageUrls", reportDate, {
    flat: "1", filter_limit: "-1", showColumns: "label,nb_hits",
  });
  if (!Array.isArray(payload)) return null;
  const rows = payload.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    const hits = toFiniteNumber(row.nb_hits);
    if (typeof row.label !== "string" || hits === null || !Number.isSafeInteger(hits)) return null;
    return { label: row.label, nb_hits: hits };
  });
  return rows.some((row) => row === null) ? null : rows as MatomoPageUrl[];
}

function normalizeReferrerRow(row: Record<string, unknown>): MatomoReferrer | null {
  const visits = toFiniteNumber(row.nb_visits);
  const conversions = toFiniteNumber(row.nb_conversions ?? row[`goal_${BOOKING_GOAL_ID}_nb_conversions`]);
  if (typeof row.label !== "string" || !row.label.trim() || visits === null || !Number.isSafeInteger(visits) || conversions === null || !Number.isSafeInteger(conversions)) return null;
  return { label: row.label, nb_visits: visits, nb_conversions: conversions };
}

function normalizeReferrerRows(payload: unknown): MatomoReferrer[] | null {
  if (!Array.isArray(payload)) return null;
  const rows = payload.map((row) => row && typeof row === "object" && !Array.isArray(row) ? normalizeReferrerRow(row as Record<string, unknown>) : null);
  return rows.some((row) => row === null) ? null : rows as MatomoReferrer[];
}

export async function fetchReferrers(reportDate: string): Promise<MatomoReferrer[] | null> {
  return normalizeReferrerRows(await fetchMatomoJson("Referrers.getReferrerType", reportDate, { idGoal: BOOKING_GOAL_ID }));
}

export async function fetchCampaigns(reportDate: string): Promise<MatomoCampaign[] | null> {
  return normalizeReferrerRows(await fetchMatomoJson("Referrers.getCampaigns", reportDate, { idGoal: BOOKING_GOAL_ID }));
}

export async function fetchSearchEngines(reportDate: string): Promise<MatomoReferrer[] | null> {
  return normalizeReferrerRows(
    await fetchMatomoJson("Referrers.getSearchEngines", reportDate, {
      idGoal: BOOKING_GOAL_ID,
      filter_limit: "100",
    }),
  );
}

export async function fetchSocials(reportDate: string): Promise<MatomoReferrer[] | null> {
  return normalizeReferrerRows(
    await fetchMatomoJson("Referrers.getSocials", reportDate, {
      idGoal: BOOKING_GOAL_ID,
      filter_limit: "100",
    }),
  );
}

function getBookingFlowPageviewCount(pageUrls: MatomoPageUrl[]) {
  return pageUrls.reduce((sum, row) => {
    const rawLabel = row.label.trim();

    if (!rawLabel) {
      return sum;
    }

    let pathname = rawLabel.split(/[?#]/, 1)[0];

    try {
      if (rawLabel.startsWith("http://") || rawLabel.startsWith("https://")) {
        pathname = new URL(rawLabel).pathname;
      }
    } catch {
      return sum;
    }

    if (pathname === "/rezervace" || pathname === "/rezervace/") {
      return sum + row.nb_hits;
    }

    return sum;
  }, 0);
}

export async function getMatomoReportingHealth(reportDate = getPragueLocalDate(new Date())): Promise<MatomoReportingHealth> {
  if (!getMatomoConfig()) {
    return {
      status: "disabled",
      message: "Matomo není nakonfigurované.",
    };
  }

  const payload = await fetchMatomoJsonRaw("VisitsSummary.get", reportDate);

  if (payload === null) {
    return {
      status: "error",
      message: "Matomo reporting je dočasně nedostupný.",
    };
  }

  const errorMessage = getMatomoErrorMessage(payload);

  if (!errorMessage && normalizeVisitsPayload(payload) !== null) {
    return { status: "ok" };
  }

  if (errorMessage && /too many failed logins|invalid token|authentication|not authorized/i.test(errorMessage)) {
    return {
      status: "blocked",
      message: "Matomo reporting je dočasně zablokovaný. Zkontroluj API token nebo lockout v Matomu.",
    };
  }

  return {
    status: "error",
    message: "Matomo reporting vrátil chybu. Zkontroluj konfiguraci nebo oprávnění API tokenu.",
  };
}

type LoadPublicServices = () => Promise<Array<{ slug: string }>>;

async function fetchPublicServiceSlugs(loadPublicServices: LoadPublicServices, deadlineAt: number): Promise<Set<string>> {
  const remainingMs = deadlineAt - Date.now();
  if (remainingMs <= 0) return new Set();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const entries = await Promise.race([
      loadPublicServices(),
      new Promise<[]>(resolve => {
        timeoutId = setTimeout(() => resolve([]), remainingMs);
      }),
    ]);
    return new Set(entries.map(({ slug }) => slug));
  } catch {
    return new Set();
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

// Separate unfiltered diagnostic report; only its aggregates are cached or returned.
export async function fetchMarketingDiagnostics(
  reportDate: string,
  filteredVisits: Promise<MatomoVisits | null>,
  deadlineAt: number,
  loadPublicServices: LoadPublicServices = getPublicServiceSitemapEntries,
): Promise<MarketingDiagnostics> {
  const summary = normalizeVisitsPayload(await fetchMatomoJson("VisitsSummary.get", reportDate, { columns: "nb_visits" }, deadlineAt, true));
  const rawVisits = summary?.nb_visits ?? null;
  const partial = { rawVisits, excludedVisits: null, details: null };
  if (rawVisits === null || rawVisits > AVAILABILITY_VISITS_PAGE_SIZE * AVAILABILITY_VISITS_MAX_PAGES) return partial;
  const visits: MarketingVisit[] = [];
  const seen = new Set<string>();
  for (let page = 0; rawVisits > visits.length && page < AVAILABILITY_VISITS_MAX_PAGES; page++) {
    const rows = await fetchMatomoJson("Live.getLastVisitsDetails", reportDate, {
      filter_limit: String(AVAILABILITY_VISITS_PAGE_SIZE), filter_offset: String(page * AVAILABILITY_VISITS_PAGE_SIZE),
      flat: "0", doNotFetchActions: "0",
      showColumns: "idVisit,lastActionTimestamp,provider,operatingSystemCode,referrerType,referrerName,actionDetails",
    }, deadlineAt, true);
    if (!Array.isArray(rows)) return partial;
    for (const candidate of rows) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return partial;
      const row = candidate as Record<string, unknown>;
      const id = String(row.idVisit ?? "");
      const timestamp = toFiniteNumber(row.lastActionTimestamp);
      if (!/^\d+$/.test(id) || seen.has(id) || timestamp === null || !Number.isSafeInteger(timestamp)) return partial;
      const date = new Date(timestamp * 1000);
      if (Number.isNaN(date.getTime())) return partial;
      seen.add(id);
      if (getPragueLocalDate(date) !== reportDate) continue;
      if (typeof row.provider !== "string" || typeof row.operatingSystemCode !== "string" ||
          typeof row.referrerType !== "string" || typeof row.referrerName !== "string" || !Array.isArray(row.actionDetails) ||
          row.actionDetails.some(a => !a || typeof a !== "object" || Array.isArray(a))) return partial;
      visits.push({ provider: row.provider, operatingSystemCode: row.operatingSystemCode, referrerType: row.referrerType, referrerName: row.referrerName, actionDetails: row.actionDetails });
    }
    if (rows.length < AVAILABILITY_VISITS_PAGE_SIZE) break;
  }
  if (visits.length !== rawVisits) return partial;
  const expectedFiltered = (await filteredVisits)?.nb_visits ?? null;
  if (expectedFiltered === null) return partial;
  const hasServiceCta = visits.some(visit => visit.actionDetails.some(action =>
    action.type === "event" && action.eventCategory === "CTA"
    && (action.eventAction === "Rezervace klik" || action.eventAction === "Detail služby klik")
    && typeof action.eventName === "string" && action.eventName.split(" | ").length === 3,
  ));
  const publicServiceSlugs = hasServiceCta ? await fetchPublicServiceSlugs(loadPublicServices, deadlineAt) : new Set<string>();
  return summarizeMarketingVisits(visits, expectedFiltered, publicServiceSlugs);
}

async function collectDashboardAnalytics(reportDate: string): Promise<DashboardAnalytics> {
  try {
    const availabilityDeadline = Date.now() + AVAILABILITY_REPORT_TIMEOUT_MS;
    const filteredVisits = fetchVisits(reportDate);
    const [visitsSummary, bookingGoal, pageUrls, eventCounts, referrers, campaigns, searchEngines, socials, availabilityVisits, availabilityBreakdown, marketingDiagnostics] = await Promise.all([
      filteredVisits,
      fetchBookingGoal(reportDate),
      fetchPageUrls(reportDate),
      Promise.all([
        fetchEventVisitCount(reportDate, bookingEventLabels.started, bookingFunnelLegacyAliases.started),
        fetchEventVisitCount(reportDate, bookingEventLabels.service, bookingFunnelLegacyAliases.service),
        fetchEventVisitCount(reportDate, bookingEventLabels.term, bookingFunnelLegacyAliases.term),
        fetchEventVisitCount(reportDate, bookingEventLabels.contact, bookingFunnelLegacyAliases.contact),
        fetchEventVisitCount(reportDate, bookingEventLabels.submitted, bookingFunnelLegacyAliases.submitted),
        fetchEventVisitCount(reportDate, bookingEventLabels.created, bookingFunnelLegacyAliases.created),
        fetchEventVisitCount(reportDate, bookingContactQualityLabels.fieldFocus),
        fetchEventVisitCount(reportDate, bookingContactQualityLabels.fieldInputStarted),
        fetchEventVisitCount(reportDate, bookingContactQualityLabels.fieldError),
      ]),
      fetchReferrers(reportDate),
      fetchCampaigns(reportDate),
      fetchSearchEngines(reportDate),
      fetchSocials(reportDate),
      fetchAvailabilityVisitCounts(reportDate, availabilityDeadline),
      fetchAvailabilityServiceBreakdown(reportDate, availabilityDeadline),
      fetchMarketingDiagnostics(reportDate, filteredVisits, availabilityDeadline).catch(() => ({
        rawVisits: null, excludedVisits: null, details: null,
      })),
    ]);

    const visitsAvailable = visitsSummary !== null;
    const visits = visitsSummary?.nb_visits ?? 0;
    const bookingPageviews = getBookingFlowPageviewCount(pageUrls ?? []);
    const bookingEventsAvailable = eventCounts.every((count) => count !== null);
    const [started, service, term, contact, submitted, created, contactFieldFocus, contactFieldInputStarted, contactFieldError] =
      eventCounts.map((count) => count ?? 0);
    const bookingActivity = { started, service, term, contact, submitted, created };
    const availabilityDiagnostics: DashboardAnalytics["availabilityDiagnostics"] = availabilityVisits.available ? {
      available: true,
      coverageStatus: availabilityBreakdown === null ? "partial" : "active",
      dateSelected: availabilityVisits.dateSelected,
      availabilityOffered: availabilityVisits.availabilityOffered,
      availabilityVisible: availabilityVisits.availabilityVisible,
      timeSelected: availabilityVisits.timeSelected,
      dateWithoutTimeRate: availabilityVisits.dateSelected && availabilityVisits.dateAndTime !== null
        ? Math.round(((availabilityVisits.dateSelected - availabilityVisits.dateAndTime) / availabilityVisits.dateSelected) * 10000) / 100
        : null,
      visibleWithoutTimeRate: availabilityVisits.availabilityVisible && availabilityVisits.visibleAndTime !== null
        ? Math.round(((availabilityVisits.availabilityVisible - availabilityVisits.visibleAndTime) / availabilityVisits.availabilityVisible) * 10000) / 100
        : null,
      averageOfferedTimes: availabilityBreakdown?.averageOfferedTimes ?? null,
      services: availabilityBreakdown?.services ?? null,
    } : {
      ...unavailableAvailabilityDiagnostics,
      coverageStatus: availabilityVisits.coverageStatus,
    };
    const conversions = bookingGoal?.nb_conversions ?? 0;
    const contactStepStarted = contact;
    const sourcesAvailable = referrers !== null;
    const sourceDetailsAvailable = campaigns !== null && searchEngines !== null && socials !== null;
    const topReferrer = (referrers ?? []).reduce<MatomoReferrer | null>(
      (top, referrer) => (!top || referrer.nb_visits > top.nb_visits ? referrer : top),
      null,
    );
    const sources = buildSourceRows(referrers ?? [], campaigns ?? [], searchEngines ?? [], socials ?? []).filter((row) => row.visits > 0);
    const focusRate = contactStepStarted > 0 ? Math.round((contactFieldFocus / contactStepStarted) * 10000) / 100 : null;
    const inputRate =
      contactStepStarted > 0 ? Math.round((contactFieldInputStarted / contactStepStarted) * 10000) / 100 : null;
    const errorRate = contactStepStarted > 0 ? Math.round((contactFieldError / contactStepStarted) * 10000) / 100 : null;

    const reportingMessages = [];
    if (bookingGoal === null) {
      reportingMessages.push("Matomo teď neposkytuje počet konverzí rezervačního cíle ani konverzní míru.");
    }
    if (!visitsAvailable) reportingMessages.push("Matomo teď neposkytuje platný souhrnný počet návštěv.");
    if (!sourcesAvailable) reportingMessages.push("Matomo teď neposkytuje souhrn zdrojů návštěvnosti.");
    if (sourcesAvailable && !sourceDetailsAvailable) reportingMessages.push("Souhrnné zdroje zůstávají dostupné, jejich podrobný rozpad je neúplný.");
    if (pageUrls === null) {
      reportingMessages.push("Matomo teď neposkytuje počet zobrazení stránky rezervace.");
    }
    if (!bookingEventsAvailable) {
      reportingMessages.push("Matomo teď neposkytuje úplné počty návštěv pro rezervační události a kontaktní krok.");
    }
    if (availabilityDiagnostics.coverageStatus === "partial" || availabilityDiagnostics.coverageStatus === "unavailable") {
      reportingMessages.push("Diagnostika výběru termínu je částečná nebo dočasně nedostupná.");
    }
    const hasAnyReport = [visitsAvailable, bookingGoal !== null, pageUrls !== null, bookingEventsAvailable, sourcesAvailable, marketingDiagnostics.rawVisits !== null].some(Boolean);

    return {
      bookingGoalAvailable: bookingGoal !== null,
      bookingEventsAvailable,
      bookingPageviewsAvailable: pageUrls !== null,
      visitsAvailable,
      sourcesAvailable,
      sourceDetailsAvailable,
      reportingStatus: hasAnyReport
        ? reportingMessages.length > 0 ? "partial" : "ok"
        : "error",
      reportingMessage: hasAnyReport ? reportingMessages.join(" ") || undefined : "Matomo reporting je dočasně nedostupný.",
      periodLabel: DASHBOARD_ANALYTICS_PERIOD_LABEL,
      marketingDiagnostics,
      visits,
      conversions,
      conversionRate: bookingGoal && visitsAvailable && visits > 0 ? bookingGoal.conversion_rate : null,
      topSource: sourcesAvailable && (referrers ?? []).some((referrer) => referrer.nb_visits > 0)
        ? sources[0]?.label ?? (topReferrer ? mapReferrerTypeLabel(topReferrer.label) : "")
        : "",
      sources,
      bookingPageviews,
      bookingActivity,
      availabilityDiagnostics,
      contactStepQuality: {
        started: contactStepStarted,
        fieldFocus: contactFieldFocus,
        fieldInputStarted: contactFieldInputStarted,
        fieldError: contactFieldError,
        focusRate,
        inputRate,
        errorRate,
      },
    };
  } catch (error) {
    if (process.env.NODE_ENV === "development") {
      console.warn("Matomo dashboard analytics aggregation failed.", error);
    }

    return DEFAULT_DASHBOARD_ANALYTICS;
  }
}

const getCachedDashboardAnalytics = unstable_cache(
  async (configurationFingerprint: string, reportDate: string): Promise<DashboardAnalytics | null> => {
    void configurationFingerprint;
    const report = await collectDashboardAnalytics(reportDate);
    if (report.reportingStatus === "error") throw new MatomoUnavailableReportError();
    return report;
  },
  ["matomo-dashboard-report-v11"],
  { revalidate: MATOMO_REVALIDATE_SECONDS },
);

export async function getDashboardAnalytics(reportDate = getPragueLocalDate(new Date())): Promise<DashboardAnalytics> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const config = getMatomoConfig();
    const loadReport = async () => {
      if (process.env.NODE_ENV !== "production" || !config) return collectDashboardAnalytics(reportDate);
      try {
        const fingerprint = createHash("sha256").update(`${config.url}\n${config.siteId}\n${config.authToken}`).digest("hex");
        return await getCachedDashboardAnalytics(fingerprint, reportDate) ?? DEFAULT_DASHBOARD_ANALYTICS;
      } catch (error) {
        if (error instanceof MatomoUnavailableReportError) return DEFAULT_DASHBOARD_ANALYTICS;
        return collectDashboardAnalytics(reportDate);
      }
    };
    return await Promise.race([
      loadReport(),
      new Promise<DashboardAnalytics>((resolve) => {
        timeoutId = setTimeout(() => resolve({
          ...DEFAULT_DASHBOARD_ANALYTICS,
          reportingMessage: "Matomo reporting překročil časový limit.",
        }), MATOMO_REPORT_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

// Historical marketing is opt-in and has its own budget. No Live API scans or
// changes to the existing daily report/cache. At most five requests in flight.
const MARKETING_PERIOD_TIMEOUT_MS = 12_000;
const periodReportMethods = {
  summary: "VisitsSummary.get",
  channels: "Referrers.getReferrerType",
  campaigns: "Referrers.getCampaigns",
  search: "Referrers.getSearchEngines",
  social: "Referrers.getSocials",
  websites: "Referrers.getWebsites",
} as const satisfies Record<keyof MarketingScopePayload, MatomoMethod>;

function periodEventSegment(metric: MarketingMetric): string | undefined {
  const full = metric === "started" ? bookingEventLabels.started
    : metric === "timeSelected" ? bookingEventLabels.term
    : metric === "created" ? bookingEventLabels.created : undefined;
  if (!full) return undefined;
  const actions = [full, full.split(" / ")[1] ?? full].map(label => "eventAction==" + encodeURIComponent(label)).join(",");
  return "eventCategory==" + encodeURIComponent(BOOKING_EVENT_CATEGORY) + ";" + actions;
}

export async function collectMarketingPeriod(range: MarketingPeriodRange): Promise<MarketingPeriodReport> {
  const date = range.startDate + "," + range.endDate;
  const deadlineAt = Date.now() + MARKETING_PERIOD_TIMEOUT_MS;
  const empty = (): MarketingScopePayload => ({ summary: null, channels: null, campaigns: null, search: null, social: null, websites: null });
  const payloads: Record<MarketingMetric, MarketingScopePayload> = {
    rawVisits: empty(), filteredVisits: empty(), started: empty(), timeSelected: empty(), created: empty(),
  };
  for (const key of Object.keys(periodReportMethods) as Array<keyof MarketingScopePayload>) {
    if (Date.now() >= deadlineAt) break;
    await Promise.all(MARKETING_METRICS.map(async metric => {
      const segment = periodEventSegment(metric);
      payloads[metric][key] = await fetchMatomoJson(periodReportMethods[key], date, {
        period: "range", language: "en", flat: "0", expanded: "0", filter_limit: "-1",
        ...(key === "summary" ? { columns: "nb_visits" } : {}),
        ...(segment ? { segment } : {}),
      }, deadlineAt, metric === "rawVisits");
    }));
    if (key === "summary" && !summarizeMarketingTotals(payloads)) {
      return { ...range, status: "error", totals: null, campaigns: null, sources: null };
    }
  }
  return summarizeMarketingPeriod(range, payloads);
}

const marketingPeriodCache = createMarketingPeriodCache({ ttlMs: MATOMO_REVALIDATE_SECONDS * 1000 });

export async function getMarketingPeriodReport(days: MarketingPeriodDays, today = getPragueLocalDate(new Date())): Promise<MarketingPeriodReport> {
  const range = getMarketingPeriodRange(today, days);
  const config = getMatomoConfig();
  const unavailable: MarketingPeriodReport = { ...range, status: "error", totals: null, campaigns: null, sources: null };
  if (!config) return unavailable;
  if (process.env.NODE_ENV !== "production") return collectMarketingPeriod(range);
  const fingerprint = createHash("sha256").update(config.url + "\n" + config.siteId + "\n" + config.authToken).digest("hex");
  try {
    const key = JSON.stringify([fingerprint, range.days, range.startDate, range.endDate]);
    return await marketingPeriodCache.get(key, () => collectMarketingPeriod(range));
  } catch {
    // No repeated full report on cache or upstream failure.
    return unavailable;
  }
}
