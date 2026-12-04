import "server-only";

import { env } from "@/config/env";
import { buildSourceRows, mapReferrerTypeLabel } from "./matomo-sources";

export type MatomoVisits = { nb_visits: number };
export type MatomoEvent = { label: string; nb_visits: number };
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
  periodLabel: string;
  visits: number;
  conversions: number;
  conversionRate: number;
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
    services: Array<{ service: string; offeredEvents: number; visibleEvents: number; selectedTimeEvents: number }> | null;
  };
  contactStepQuality: {
    started: number;
    fieldFocus: number;
    fieldInputStarted: number;
    fieldError: number;
    focusRate: number;
    inputRate: number;
    errorRate: number;
  };
};

const MATOMO_REVALIDATE_SECONDS = 300;
const AVAILABILITY_VISITS_PAGE_SIZE = 250;
const AVAILABILITY_VISITS_MAX_PAGES = 40;
const BOOKING_GOAL_ID = "1";
const BOOKING_EVENT_CATEGORY = "Rezervace";
const DASHBOARD_ANALYTICS_PERIOD_LABEL = "Dnes";
const DEFAULT_VISITS: MatomoVisits = { nb_visits: 0 };
const DEFAULT_DASHBOARD_ANALYTICS: DashboardAnalytics = {
  reportingStatus: "error",
  periodLabel: DASHBOARD_ANALYTICS_PERIOD_LABEL,
  visits: 0,
  conversions: 0,
  conversionRate: 0,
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
    focusRate: 0,
    inputRate: 0,
    errorRate: 0,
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

type MatomoMethod =
  | "VisitsSummary.get"
  | "Actions.getPageUrls"
  | "Events.getCategory"
  | "Events.getAction"
  | "Live.getLastVisitsDetails"
  | "Goals.get"
  | "Referrers.getReferrerType"
  | "Referrers.getCampaigns"
  | "Referrers.getSearchEngines"
  | "Referrers.getSocials";

type MatomoApiErrorPayload = {
  result: string;
  message?: string;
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
  extraSearchParams?: Record<string, string>,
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
    apiUrl.searchParams.set("date", "today");
    apiUrl.searchParams.set("format", "JSON");
    apiUrl.searchParams.set("token_auth", config.authToken);
    for (const [key, value] of Object.entries(extraSearchParams ?? {})) {
      apiUrl.searchParams.set(key, value);
    }

    return apiUrl;
  } catch (error) {
    if (process.env.NODE_ENV === "development") {
      console.warn("Matomo Reporting API URL is invalid.", error);
    }

    return null;
  }
}

function toFiniteNumber(value: unknown) {
  const numberValue = typeof value === "number" ? value : Number(value);

  return Number.isFinite(numberValue) ? numberValue : 0;
}

function toFinitePercent(value: unknown) {
  return toFiniteNumber(typeof value === "string" ? value.replace(/\s*%$/, "") : value);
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

  return value.message?.trim() || "Matomo reporting vrátil chybu.";
}

function normalizeVisitsPayload(payload: unknown): MatomoVisits {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return DEFAULT_VISITS;
  }

  const { nb_visits, value } = payload as Record<string, unknown>;
  return { nb_visits: toFiniteNumber(nb_visits ?? value) };
}

function normalizeGoalPayload(payload: unknown): MatomoGoal {
  const candidate = Array.isArray(payload)
    ? payload[0]
    : payload && typeof payload === "object"
      ? ((payload as Record<string, unknown>)[BOOKING_GOAL_ID] ?? payload)
      : null;

  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { nb_conversions: 0, conversion_rate: 0, revenue: 0 };
  }

  const row = candidate as Record<string, unknown>;
  return {
    nb_conversions: toFiniteNumber(row.nb_conversions),
    conversion_rate: toFinitePercent(row.conversion_rate),
    revenue: toFiniteNumber(row.revenue),
  };
}

function normalizeRows<T>(
  payload: unknown,
  normalize: (row: Record<string, unknown>) => T,
): T[] {
  if (!Array.isArray(payload)) {
    return [];
  }

  return payload
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    .map(normalize);
}

async function fetchMatomoJsonRaw(
  method: MatomoMethod,
  extraSearchParams?: Record<string, string>,
) {
  const url = buildMatomoApiUrl(method, extraSearchParams);

  if (!url) {
    return null;
  }

  try {
    const response = await fetch(url, {
      next: { revalidate: MATOMO_REVALIDATE_SECONDS },
    });

    if (!response.ok) {
      return null;
    }

    return await response.json();
  } catch (error) {
    if (process.env.NODE_ENV === "development") {
      console.warn(`Matomo Reporting API request failed for ${method}.`, error);
    }

    return null;
  }
}

async function fetchMatomoJson(
  method: MatomoMethod,
  extraSearchParams?: Record<string, string>,
) {
  const payload = await fetchMatomoJsonRaw(method, extraSearchParams);

  if (getMatomoErrorMessage(payload)) {
    return null;
  }

  return payload;
}

async function getEventCount(events: MatomoEvent[], fullLabel: string, legacyFullLabels: readonly string[] = []) {
  const labels = new Set([fullLabel, ...legacyFullLabels].flatMap((label) => [
    label,
    label.split(" / ")[1] ?? label,
  ]));
  const matchingEvents = events.filter((event) => labels.has(event.label) && event.nb_visits > 0);
  const lowerBound = Math.max(0, ...matchingEvents.map((event) => event.nb_visits));

  if (new Set(matchingEvents.map((event) => event.label)).size < 2) {
    return { count: lowerBound, partial: false };
  }

  // Jeden segment počítá návštěvu s oběma akcemi jen jednou.
  const actionSegment = [...labels].map((label) => `eventAction==${encodeURIComponent(label)}`).join(",");
  const result = await fetchMatomoJson("VisitsSummary.get", {
    columns: "nb_visits",
    segment: `eventCategory==${encodeURIComponent(BOOKING_EVENT_CATEGORY)};${actionSegment}`,
  });
  const count = normalizeVisitsPayload(result).nb_visits;
  return { count: Math.max(lowerBound, count), partial: count < lowerBound };
}

const availabilityActionAliases = {
  marker: ["Diagnostika výběru termínu aktivní", "Rezervace / Diagnostika výběru termínu aktivní"],
  date: ["Datum vybráno", "Rezervace / Datum vybráno"],
  offered: ["Počet nabídnutých časů", "Rezervace / Počet nabídnutých časů"],
  visible: ["Nabídka časů zobrazena", "Rezervace / Nabídka časů zobrazena"],
  time: ["Čas vybrán", "Rezervace / Čas vybrán"],
} as const;

type AvailabilityVisitCounts = {
  available: boolean;
  coverageStatus: "active" | "not_measured" | "partial" | "unavailable";
  dateSelected: number | null;
  availabilityOffered: number | null;
  availabilityVisible: number | null;
  timeSelected: number | null;
  dateAndTime: number | null;
  visibleAndTime: number | null;
};

const unavailableAvailabilityCounts: AvailabilityVisitCounts = {
  available: false,
  coverageStatus: "unavailable",
  dateSelected: null,
  availabilityOffered: null,
  availabilityVisible: null,
  timeSelected: null,
  dateAndTime: null,
  visibleAndTime: null,
};

function hasAvailabilityAction(visit: Record<string, unknown>, aliases: readonly string[]) {
  return Array.isArray(visit.actionDetails) && visit.actionDetails.some((candidate) => {
    if (!candidate || typeof candidate !== "object") return false;
    const action = candidate as Record<string, unknown>;
    return action.type === "event"
      && action.eventCategory === BOOKING_EVENT_CATEGORY
      && aliases.includes(String(action.eventAction ?? ""));
  });
}

export async function fetchAvailabilityVisitCounts(): Promise<AvailabilityVisitCounts> {
  const expectedPayload = await fetchMatomoJson("VisitsSummary.get", {
    columns: "nb_visits",
    segment: `eventCategory==${encodeURIComponent(BOOKING_EVENT_CATEGORY)}`,
  });
  if (expectedPayload === null) return unavailableAvailabilityCounts;
  const expectedVisits = normalizeVisitsPayload(expectedPayload).nb_visits;
  if (expectedVisits > AVAILABILITY_VISITS_PAGE_SIZE * AVAILABILITY_VISITS_MAX_PAGES) {
    return { ...unavailableAvailabilityCounts, coverageStatus: "partial" };
  }

  const visitIds = new Set<string>();
  let visitsFetched = 0;
  let markerVisits = 0;
  let dateSelected = 0;
  let availabilityOffered = 0;
  let availabilityVisible = 0;
  let timeSelected = 0;
  let dateAndTime = 0;
  let visibleAndTime = 0;
  let legacyVisitsWithoutMarker = false;
  for (let page = 0; page < AVAILABILITY_VISITS_MAX_PAGES && visitsFetched < expectedVisits; page += 1) {
    const offset = page * AVAILABILITY_VISITS_PAGE_SIZE;
    const payload = await fetchMatomoJson("Live.getLastVisitsDetails", {
      segment: `eventCategory==${encodeURIComponent(BOOKING_EVENT_CATEGORY)}`,
      filter_limit: String(AVAILABILITY_VISITS_PAGE_SIZE),
      filter_offset: String(offset),
      flat: "0",
      doNotFetchActions: "0",
      showColumns: "idVisit,actionDetails",
    });
    if (!Array.isArray(payload)) return unavailableAvailabilityCounts;
    if (payload.length === 0) return { ...unavailableAvailabilityCounts, coverageStatus: "partial" };

    for (const candidate of payload) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
        return { ...unavailableAvailabilityCounts, coverageStatus: "partial" };
      }
      const visit = candidate as Record<string, unknown>;
      const id = String(visit.idVisit ?? "");
      if (!id || !Array.isArray(visit.actionDetails) || visitIds.has(id)) {
        return { ...unavailableAvailabilityCounts, coverageStatus: "partial" };
      }
      visitIds.add(id);
      visitsFetched += 1;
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

    if (payload.length < AVAILABILITY_VISITS_PAGE_SIZE && visitsFetched < expectedVisits) {
      return { ...unavailableAvailabilityCounts, coverageStatus: "partial" };
    }
  }

  if (visitsFetched !== expectedVisits) return { ...unavailableAvailabilityCounts, coverageStatus: "partial" };

  if (markerVisits === 0) return { ...unavailableAvailabilityCounts, coverageStatus: "not_measured" };
  if (legacyVisitsWithoutMarker) return { ...unavailableAvailabilityCounts, coverageStatus: "partial" };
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

export async function fetchVisits(): Promise<MatomoVisits> {
  return normalizeVisitsPayload(await fetchMatomoJson("VisitsSummary.get"));
}

export async function fetchEvents(): Promise<MatomoEvent[] | null> {
  const payload = await fetchMatomoJson("Events.getCategory", {
    expanded: "1",
    secondaryDimension: "eventAction",
    filter_limit: "-1",
  });
  if (!Array.isArray(payload)) return null;

  const category = payload.find((row) => row?.label === BOOKING_EVENT_CATEGORY);
  if (!category) return [];
  if (!Array.isArray(category.subtable)) return null;

  return normalizeRows(category.subtable, (row) => ({
    label: String(row.label ?? ""),
    nb_visits: toFiniteNumber(row.nb_visits),
  }));
}

async function fetchAverageOfferedTimes() {
  const payload = await fetchMatomoJson("Events.getAction", {
    segment: `eventCategory==${encodeURIComponent(BOOKING_EVENT_CATEGORY)}`,
    filter_limit: "-1",
  });
  if (!Array.isArray(payload)) return null;
  const row = payload.find((candidate) => candidate?.label === "Počet nabídnutých časů"
    || candidate?.label === "Rezervace / Počet nabídnutých časů");
  if (!row || row.avg_event_value === undefined) return null;
  const average = Number(row.avg_event_value);
  return Number.isFinite(average) ? Math.round(average * 100) / 100 : null;
}

async function fetchAvailabilityServiceBreakdown() {
  const actions = ["Počet nabídnutých časů", "Nabídka časů zobrazena", "Čas vybrán"] as const;
  const reports = await Promise.all(actions.map((action) => fetchMatomoJson("Events.getAction", {
    segment: `eventCategory==${encodeURIComponent(BOOKING_EVENT_CATEGORY)};eventAction==${encodeURIComponent(action)}`,
    expanded: "1",
    secondaryDimension: "eventName",
    filter_limit: "-1",
  })));
  if (reports.some((report) => !Array.isArray(report))) return null;
  const byService = new Map<string, [number, number, number]>();
  reports.forEach((report, actionIndex) => {
    if (!Array.isArray(report)) return;
    for (const actionRow of report) {
      const nameRows = Array.isArray(actionRow?.subtable) ? actionRow.subtable : [actionRow];
      for (const nameRow of nameRows) {
        const label = String(nameRow?.label ?? "");
        const service = actionIndex === 2
          ? label.match(/ \| ([a-z0-9]+(?:-[a-z0-9]+)*)$/)?.[1]
          : label.match(/^([a-z0-9]+(?:-[a-z0-9]+)*) \| /)?.[1];
        if (!service) continue;
        const values = byService.get(service) ?? [0, 0, 0];
        values[actionIndex] += toFiniteNumber(nameRow.nb_events);
        byService.set(service, values);
      }
    }
  });
  return [...byService.entries()]
    .map(([service, [offeredEvents, visibleEvents, selectedTimeEvents]]) => ({
      service,
      offeredEvents,
      visibleEvents,
      selectedTimeEvents,
    }))
    .sort((left, right) => left.service.localeCompare(right.service));
}

export async function fetchBookingGoal(): Promise<MatomoGoal | null> {
  const payload = await fetchMatomoJson("Goals.get", { idGoal: BOOKING_GOAL_ID });
  return payload === null ? null : normalizeGoalPayload(payload);
}

export async function fetchPageUrls(): Promise<MatomoPageUrl[] | null> {
  const payload = await fetchMatomoJson("Actions.getPageUrls", {
    flat: "1", filter_limit: "-1", showColumns: "label,nb_hits",
  });
  if (!Array.isArray(payload)) return null;

  return normalizeRows(payload, (row) => ({
    label: String(row.label ?? ""),
    nb_hits: toFiniteNumber(row.nb_hits),
  }));
}

export async function fetchReferrers(): Promise<MatomoReferrer[]> {
  return normalizeRows(await fetchMatomoJson("Referrers.getReferrerType", { idGoal: BOOKING_GOAL_ID }), (row) => ({
    label: String(row.label ?? ""),
    nb_visits: toFiniteNumber(row.nb_visits),
    nb_conversions: toFiniteNumber(row.nb_conversions ?? row[`goal_${BOOKING_GOAL_ID}_nb_conversions`]),
  }));
}

export async function fetchCampaigns(): Promise<MatomoCampaign[]> {
  return normalizeRows(await fetchMatomoJson("Referrers.getCampaigns", { idGoal: BOOKING_GOAL_ID }), (row) => ({
    label: String(row.label ?? ""),
    nb_visits: toFiniteNumber(row.nb_visits),
    nb_conversions: toFiniteNumber(row.nb_conversions ?? row[`goal_${BOOKING_GOAL_ID}_nb_conversions`]),
  }));
}

export async function fetchSearchEngines(): Promise<MatomoReferrer[]> {
  return normalizeRows(
    await fetchMatomoJson("Referrers.getSearchEngines", {
      idGoal: BOOKING_GOAL_ID,
      filter_limit: "100",
    }),
    (row) => ({
      label: String(row.label ?? ""),
      nb_visits: toFiniteNumber(row.nb_visits),
      nb_conversions: toFiniteNumber(row.nb_conversions ?? row[`goal_${BOOKING_GOAL_ID}_nb_conversions`]),
    }),
  );
}

export async function fetchSocials(): Promise<MatomoReferrer[]> {
  return normalizeRows(
    await fetchMatomoJson("Referrers.getSocials", {
      idGoal: BOOKING_GOAL_ID,
      filter_limit: "100",
    }),
    (row) => ({
      label: String(row.label ?? ""),
      nb_visits: toFiniteNumber(row.nb_visits),
      nb_conversions: toFiniteNumber(row.nb_conversions ?? row[`goal_${BOOKING_GOAL_ID}_nb_conversions`]),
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

export async function getMatomoReportingHealth(): Promise<MatomoReportingHealth> {
  if (!getMatomoConfig()) {
    return {
      status: "disabled",
      message: "Matomo není nakonfigurované.",
    };
  }

  const payload = await fetchMatomoJsonRaw("VisitsSummary.get");

  if (payload === null) {
    return {
      status: "error",
      message: "Matomo reporting je dočasně nedostupný.",
    };
  }

  const errorMessage = getMatomoErrorMessage(payload);

  if (!errorMessage) {
    return { status: "ok" };
  }

  if (errorMessage.toLowerCase().includes("too many failed logins")) {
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

export async function getDashboardAnalytics(): Promise<DashboardAnalytics> {
  try {
    const [visitsSummary, bookingGoal, pageUrls, eventReport, referrers, campaigns, searchEngines, socials] = await Promise.all([
      fetchVisits(),
      fetchBookingGoal(),
      fetchPageUrls(),
      fetchEvents(),
      fetchReferrers(),
      fetchCampaigns(),
      fetchSearchEngines(),
      fetchSocials(),
    ]);

    const visits = visitsSummary.nb_visits;
    const bookingPageviews = getBookingFlowPageviewCount(pageUrls ?? []);
    const events = eventReport ?? [];
    const eventCounts = await Promise.all([
      getEventCount(events, bookingEventLabels.started, bookingFunnelLegacyAliases.started),
      getEventCount(events, bookingEventLabels.service, bookingFunnelLegacyAliases.service),
      getEventCount(events, bookingEventLabels.term, bookingFunnelLegacyAliases.term),
      getEventCount(events, bookingEventLabels.contact, bookingFunnelLegacyAliases.contact),
      getEventCount(events, bookingEventLabels.submitted, bookingFunnelLegacyAliases.submitted),
      getEventCount(events, bookingEventLabels.created, bookingFunnelLegacyAliases.created),
      getEventCount(events, bookingContactQualityLabels.fieldFocus),
      getEventCount(events, bookingContactQualityLabels.fieldInputStarted),
      getEventCount(events, bookingContactQualityLabels.fieldError),
    ]);
    const [started, service, term, contact, submitted, created, contactFieldFocus, contactFieldInputStarted, contactFieldError] =
      eventCounts.map(({ count }) => count);
    const visitCounts = await fetchAvailabilityVisitCounts();
    const availabilityCounts = visitCounts.coverageStatus === "active"
      ? await Promise.all([fetchAverageOfferedTimes(), fetchAvailabilityServiceBreakdown()])
      : null;
    const dateSelected = visitCounts.dateSelected;
    const availabilityOffered = visitCounts.availabilityOffered;
    const availabilityVisible = visitCounts.availabilityVisible;
    const dateAndTime = visitCounts.dateAndTime;
    const visibleAndTime = visitCounts.visibleAndTime;
    const averageOfferedTimes = availabilityCounts?.[0] ?? null;
    const services = availabilityCounts?.[1] ?? null;
    const bookingActivity = { started, service, term, contact, submitted, created };
    const conversions = bookingGoal?.nb_conversions ?? 0;
    const contactStepStarted = contact;
    const topReferrer = referrers.reduce<MatomoReferrer | null>(
      (top, referrer) => (!top || referrer.nb_visits > top.nb_visits ? referrer : top),
      null,
    );
    const sources = buildSourceRows(referrers, campaigns, searchEngines, socials);
    const focusRate = contactStepStarted > 0 ? Math.round((contactFieldFocus / contactStepStarted) * 10000) / 100 : 0;
    const inputRate =
      contactStepStarted > 0 ? Math.round((contactFieldInputStarted / contactStepStarted) * 10000) / 100 : 0;
    const errorRate = contactStepStarted > 0 ? Math.round((contactFieldError / contactStepStarted) * 10000) / 100 : 0;

    const reportingMessages = [];
    if (bookingGoal === null) {
      reportingMessages.push("Matomo teď neposkytuje počet konverzí rezervačního cíle ani konverzní míru.");
    }
    if (pageUrls === null) {
      reportingMessages.push("Matomo teď neposkytuje počet zobrazení stránky rezervace.");
    }
    if (eventReport === null) {
      reportingMessages.push("Matomo teď neposkytuje údaje o rezervačních událostech a kvalitě kontaktního kroku.");
    }
    if (eventCounts.some(({ partial }) => partial)) {
      reportingMessages.push("Matomo nevrátilo sjednocené počty pro některé rezervační události. Zobrazené počty mohou být nižší než skutečné.");
    }
    if (visitCounts.coverageStatus === "partial") {
      reportingMessages.push("Diagnostika výběru termínu má v tomto období jen částečné pokrytí.");
    } else if (visitCounts.coverageStatus === "unavailable") {
      reportingMessages.push("Matomo teď neposkytuje úplná data diagnostiky výběru termínu.");
    }

    return {
      bookingGoalAvailable: bookingGoal !== null,
      bookingEventsAvailable: eventReport !== null,
      bookingPageviewsAvailable: pageUrls !== null,
      reportingStatus: reportingMessages.length > 0 ? "partial" : "ok",
      reportingMessage: reportingMessages.join(" ") || undefined,
      periodLabel: DASHBOARD_ANALYTICS_PERIOD_LABEL,
      visits,
      conversions,
      conversionRate: bookingGoal?.conversion_rate || (visits > 0 ? Math.round((conversions / visits) * 10000) / 100 : 0),
      topSource: sources[0]?.label ?? (topReferrer ? mapReferrerTypeLabel(topReferrer.label) : ""),
      sources,
      bookingPageviews,
      bookingActivity,
      availabilityDiagnostics: {
        available: visitCounts.available,
        coverageStatus: visitCounts.coverageStatus,
        dateSelected,
        availabilityOffered,
        availabilityVisible,
        timeSelected: visitCounts.available ? visitCounts.timeSelected : null,
        dateWithoutTimeRate: visitCounts.available && dateSelected !== null && dateAndTime !== null
          ? dateSelected > 0 ? Math.round((Math.max(0, dateSelected - dateAndTime) / dateSelected) * 10000) / 100 : 0
          : null,
        visibleWithoutTimeRate: visitCounts.available && availabilityVisible !== null && visibleAndTime !== null
          ? availabilityVisible > 0 ? Math.round((Math.max(0, availabilityVisible - visibleAndTime) / availabilityVisible) * 10000) / 100 : 0
          : null,
        averageOfferedTimes,
        services,
      },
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
