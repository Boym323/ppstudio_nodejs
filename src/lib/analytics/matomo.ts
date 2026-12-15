import "server-only";

import { createHash } from "node:crypto";
import { unstable_cache } from "next/cache";

import { env } from "@/config/env";
import { buildSourceRows, mapReferrerTypeLabel } from "./matomo-sources";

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
const DASHBOARD_ANALYTICS_PERIOD_LABEL = "Dnes";
const MATOMO_REQUEST_TIMEOUT_MS = 2_500;
const MATOMO_REPORT_TIMEOUT_MS = 5_000;
const MATOMO_REVALIDATE_SECONDS = 300;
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

type MatomoMethod =
  | "VisitsSummary.get"
  | "Actions.getPageUrls"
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
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const numberValue = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numberValue) && numberValue >= 0 ? numberValue : null;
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
  extraSearchParams?: Record<string, string>,
) {
  const url = buildMatomoApiUrl(method, extraSearchParams);
  const config = getMatomoConfig();

  if (!url || !config) {
    return null;
  }

  try {
    const controller = new AbortController();
    const request = fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({ token_auth: config.authToken }),
      cache: "no-store",
      signal: controller.signal,
    });
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timeoutId = setTimeout(() => {
      controller.abort();
      reject(new Error("Matomo request timed out."));
    }, MATOMO_REQUEST_TIMEOUT_MS); });
    let response: Response;
    try { response = await Promise.race([request, timeout]); } finally { if (timeoutId) clearTimeout(timeoutId); }
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      return { result: "error", message: response.status === 429 ? "Too many failed logins" : "Authentication failed" };
    }
    if (!response.ok) return null;

    let jsonTimeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([response.json(), new Promise<never>((_, reject) => { jsonTimeoutId = setTimeout(() => { controller.abort(); reject(new Error("Matomo response timed out.")); }, MATOMO_REQUEST_TIMEOUT_MS); })]);
    } finally { if (jsonTimeoutId) clearTimeout(jsonTimeoutId); }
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

async function fetchEventVisitCount(fullLabel: string, legacyFullLabels: readonly string[] = []) {
  const labels = new Set([fullLabel, ...legacyFullLabels].flatMap((label) => [
    label,
    label.split(" / ")[1] ?? label,
  ]));
  const actions = [...labels].map((label) => `eventAction==${encodeURIComponent(label)}`).join(",");
  const result = await fetchMatomoJson("VisitsSummary.get", {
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

export async function fetchVisits(): Promise<MatomoVisits | null> {
  return normalizeVisitsPayload(await fetchMatomoJson("VisitsSummary.get"));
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

export async function fetchReferrers(): Promise<MatomoReferrer[] | null> {
  return normalizeReferrerRows(await fetchMatomoJson("Referrers.getReferrerType", { idGoal: BOOKING_GOAL_ID }));
}

export async function fetchCampaigns(): Promise<MatomoCampaign[] | null> {
  return normalizeReferrerRows(await fetchMatomoJson("Referrers.getCampaigns", { idGoal: BOOKING_GOAL_ID }));
}

export async function fetchSearchEngines(): Promise<MatomoReferrer[] | null> {
  return normalizeReferrerRows(
    await fetchMatomoJson("Referrers.getSearchEngines", {
      idGoal: BOOKING_GOAL_ID,
      filter_limit: "100",
    }),
  );
}

export async function fetchSocials(): Promise<MatomoReferrer[] | null> {
  return normalizeReferrerRows(
    await fetchMatomoJson("Referrers.getSocials", {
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

async function collectDashboardAnalytics(): Promise<DashboardAnalytics> {
  try {
    const [visitsSummary, bookingGoal, pageUrls, eventCounts, referrers, campaigns, searchEngines, socials] = await Promise.all([
      fetchVisits(),
      fetchBookingGoal(),
      fetchPageUrls(),
      Promise.all([
        fetchEventVisitCount(bookingEventLabels.started, bookingFunnelLegacyAliases.started),
        fetchEventVisitCount(bookingEventLabels.service, bookingFunnelLegacyAliases.service),
        fetchEventVisitCount(bookingEventLabels.term, bookingFunnelLegacyAliases.term),
        fetchEventVisitCount(bookingEventLabels.contact, bookingFunnelLegacyAliases.contact),
        fetchEventVisitCount(bookingEventLabels.submitted, bookingFunnelLegacyAliases.submitted),
        fetchEventVisitCount(bookingEventLabels.created, bookingFunnelLegacyAliases.created),
        fetchEventVisitCount(bookingContactQualityLabels.fieldFocus),
        fetchEventVisitCount(bookingContactQualityLabels.fieldInputStarted),
        fetchEventVisitCount(bookingContactQualityLabels.fieldError),
      ]),
      fetchReferrers(),
      fetchCampaigns(),
      fetchSearchEngines(),
      fetchSocials(),
    ]);

    const visitsAvailable = visitsSummary !== null;
    const visits = visitsSummary?.nb_visits ?? 0;
    const bookingPageviews = getBookingFlowPageviewCount(pageUrls ?? []);
    const bookingEventsAvailable = eventCounts.every((count) => count !== null);
    const [started, service, term, contact, submitted, created, contactFieldFocus, contactFieldInputStarted, contactFieldError] =
      eventCounts.map((count) => count ?? 0);
    const bookingActivity = { started, service, term, contact, submitted, created };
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
    const hasAnyReport = [visitsAvailable, bookingGoal !== null, pageUrls !== null, bookingEventsAvailable, sourcesAvailable].some(Boolean);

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
      visits,
      conversions,
      conversionRate: bookingGoal && visitsAvailable && visits > 0 ? bookingGoal.conversion_rate : null,
      topSource: sourcesAvailable && (referrers ?? []).some((referrer) => referrer.nb_visits > 0)
        ? sources[0]?.label ?? (topReferrer ? mapReferrerTypeLabel(topReferrer.label) : "")
        : "",
      sources,
      bookingPageviews,
      bookingActivity,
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
  async (configurationFingerprint: string): Promise<DashboardAnalytics | null> => {
    void configurationFingerprint;
    const report = await collectDashboardAnalytics();
    if (report.reportingStatus === "error") throw new MatomoUnavailableReportError();
    return report;
  },
  ["matomo-dashboard-report-v2"],
  { revalidate: MATOMO_REVALIDATE_SECONDS },
);

export async function getDashboardAnalytics(): Promise<DashboardAnalytics> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const config = getMatomoConfig();
    const loadReport = async () => {
      if (process.env.NODE_ENV !== "production" || !config) return collectDashboardAnalytics();
      try {
        return await getCachedDashboardAnalytics(createHash("sha256").update(`${config.url}\n${config.siteId}\n${config.authToken}`).digest("hex"))
          ?? DEFAULT_DASHBOARD_ANALYTICS;
      } catch (error) {
        if (error instanceof MatomoUnavailableReportError) return DEFAULT_DASHBOARD_ANALYTICS;
        return collectDashboardAnalytics();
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
