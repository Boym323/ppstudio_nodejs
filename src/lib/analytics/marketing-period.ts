import { safeCampaign, sourceName } from "./marketing-diagnostics";

export type MarketingPeriodDays = 7 | 30;
export type MarketingPeriodRange = { days: MarketingPeriodDays; startDate: string; endDate: string };
export type MarketingPeriodRow = {
  label: string;
  rawVisits: number;
  filteredVisits: number;
  started: number;
  timeSelected: number;
  created: number;
};
export type MarketingPeriodReport = MarketingPeriodRange & {
  status: "ok" | "partial" | "error";
  totals: MarketingPeriodRow | null;
  campaigns: MarketingPeriodRow[] | null;
  sources: MarketingPeriodRow[] | null;
};
export const MARKETING_METRICS = ["rawVisits", "filteredVisits", "started", "timeSelected", "created"] as const;
export type MarketingMetric = (typeof MARKETING_METRICS)[number];
export type MarketingScopePayload = {
  summary: unknown;
  channels: unknown;
  campaigns: unknown;
  search: unknown;
  social: unknown;
  websites: unknown;
};
const channelLabels = {
  campaign: "Kampaně",
  direct: "Přímý vstup",
  search: "Vyhledávače",
  social: "Sociální sítě",
  website: "Odkazující weby",
  ai: "AI asistenti",
  other: "Ostatní zdroje",
} as const;
type Channel = keyof typeof channelLabels;
type Counts = Map<string, number>;
const maxRows = 2000;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
function count(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function sum(rows: Counts) {
  return [...rows.values()].reduce((total, n) => total + n, 0);
}
function add(rows: Counts, label: string, n: number) {
  rows.set(label, (rows.get(label) ?? 0) + n);
}

export function getMarketingPeriodRange(today: string, days: MarketingPeriodDays): MarketingPeriodRange {
  // today is already the civil date in Europe/Prague. Calendar arithmetic in UTC
  // avoids interpreting this date as a local instant across DST transitions.
  const day = Date.parse(today + "T00:00:00Z");
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== today) throw new Error("Invalid report date");
  const shift = (offset: number) => new Date(day - offset * 86_400_000).toISOString().slice(0, 10);
  return { days, startDate: shift(days), endDate: shift(1) };
}

function parseSummary(payload: unknown): number | null {
  if (!record(payload)) return null;
  return count(payload.nb_visits ?? payload.value);
}

function parseRows(payload: unknown, key: (row: Record<string, unknown>) => string | null, safeLabel: (value: string) => string): Counts | null {
  if (!Array.isArray(payload) || payload.length > maxRows) return null;
  const seen = new Set<string>();
  const result: Counts = new Map();
  for (const row of payload) {
    if (!record(row)) return null;
    const raw = key(row);
    const visits = count(row.nb_visits);
    if (!raw || !raw.trim() || seen.has(raw) || visits === null || row.is_summary === true || /^(?:others|ostatní)$/i.test(raw)) return null;
    seen.add(raw);
    add(result, safeLabel(raw), visits);
  }
  return result;
}
const rowLabel = (row: Record<string, unknown>) => typeof row.label === "string" ? row.label : null;
function channelKey(row: Record<string, unknown>) {
  // Use Matomo's segment identifier, not the localized display label.
  return typeof row.segment === "string" ? row.segment.match(/^referrerType==([a-z]+)$/)?.[1] ?? null : null;
}
function channelName(key: string): Channel {
  return Object.prototype.hasOwnProperty.call(channelLabels, key) ? key as Channel : "other";
}
function parseBreakdown(payload: unknown, total: number, safeLabel: (name: string) => string): Counts | null {
  // An empty response is valid only when the corresponding parent count is zero.
  const result = parseRows(payload, rowLabel, safeLabel);
  return result !== null && sum(result) === total ? result : null;
}
function parseScope(payload: MarketingScopePayload) {
  const visits = parseSummary(payload.summary);
  if (visits === null) return { visits, campaigns: null, sources: null };
  const channels = parseRows(payload.channels, channelKey, channelName);
  if (!channels || sum(channels) !== visits) return { visits, campaigns: null, sources: null };
  const campaigns = parseBreakdown(payload.campaigns, channels.get("campaign") ?? 0, safeCampaign);
  const search = parseBreakdown(payload.search, channels.get("search") ?? 0, name => sourceName("search", name));
  const social = parseBreakdown(payload.social, channels.get("social") ?? 0, name => sourceName("social", name));
  const websites = parseBreakdown(payload.websites, channels.get("website") ?? 0, name => sourceName("website", name));
  // Named source rows are only available if all corresponding parent totals reconcile.
  // Never substitute zero for an unavailable named source.
  const sources: Counts | null = search && social && websites ? new Map() : null;
  if (sources) {
    for (const [channel, n] of channels) {
      if (!["search", "social", "website"].includes(channel)) add(sources, channelLabels[channel as Channel], n);
    }
    for (const [channel, rows] of [["search", search], ["social", social], ["website", websites]] as const) {
      for (const [name, n] of rows!) add(sources, channelLabels[channel] + " / " + name, n);
    }
  }
  return { visits, campaigns, sources };
}

function validRow(row: MarketingPeriodRow) {
  return MARKETING_METRICS.every(key => Number.isSafeInteger(row[key]) && row[key] >= 0)
    && row.filteredVisits <= row.rawVisits
    && row.started <= row.filteredVisits
    && row.timeSelected <= row.filteredVisits
    && row.created <= row.filteredVisits;
}

function joinRows(scopes: Record<MarketingMetric, ReturnType<typeof parseScope>>, kind: "campaigns" | "sources"): MarketingPeriodRow[] | null {
  if (MARKETING_METRICS.some(key => scopes[key][kind] === null)) return null;
  const labels = new Set(MARKETING_METRICS.flatMap(key => [...scopes[key][kind]!.keys()]));
  const rows = [...labels].map(label => ({
    label,
    rawVisits: scopes.rawVisits[kind]!.get(label) ?? 0,
    filteredVisits: scopes.filteredVisits[kind]!.get(label) ?? 0,
    started: scopes.started[kind]!.get(label) ?? 0,
    timeSelected: scopes.timeSelected[kind]!.get(label) ?? 0,
    created: scopes.created[kind]!.get(label) ?? 0,
  }));
  return rows.every(validRow) ? rows.filter(row => row.rawVisits > 0).sort((a,b) => b.filteredVisits - a.filteredVisits || a.label.localeCompare(b.label, "cs")) : null;
}

// Validate the five summary responses before requesting any breakdowns.
export function summarizeMarketingTotals(payloads: Record<MarketingMetric, MarketingScopePayload>): MarketingPeriodRow | null {
  const candidate = {
    label: "Celkem",
    rawVisits: parseSummary(payloads.rawVisits.summary) ?? -1,
    filteredVisits: parseSummary(payloads.filteredVisits.summary) ?? -1,
    started: parseSummary(payloads.started.summary) ?? -1,
    timeSelected: parseSummary(payloads.timeSelected.summary) ?? -1,
    created: parseSummary(payloads.created.summary) ?? -1,
  };
  return validRow(candidate) ? candidate : null;
}

export function summarizeMarketingPeriod(range: MarketingPeriodRange, payloads: Record<MarketingMetric, MarketingScopePayload>): MarketingPeriodReport {
  const scopes = {
    rawVisits: parseScope(payloads.rawVisits),
    filteredVisits: parseScope(payloads.filteredVisits),
    started: parseScope(payloads.started),
    timeSelected: parseScope(payloads.timeSelected),
    created: parseScope(payloads.created),
  };
  const totals = summarizeMarketingTotals(payloads);
  const campaigns = totals ? joinRows(scopes, "campaigns") : null;
  const sources = totals ? joinRows(scopes, "sources") : null;
  return { ...range, status: totals === null ? "error" : campaigns === null || sources === null ? "partial" : "ok", totals, campaigns, sources };
}

export function isMarketingPeriodReport(value: unknown): value is MarketingPeriodReport {
  if (!record(value) || (value.days !== 7 && value.days !== 30) || typeof value.startDate !== "string" || typeof value.endDate !== "string"
    || !/^\d{4}-\d{2}-\d{2}$/.test(value.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(value.endDate)
    || !["ok", "partial", "error"].includes(String(value.status))) return false;
  const row = (candidate: unknown): candidate is MarketingPeriodRow =>
    record(candidate) && typeof candidate.label === "string"
    && MARKETING_METRICS.every(key => typeof candidate[key] === "number") && validRow(candidate as MarketingPeriodRow);
  return (value.totals === null || row(value.totals))
    && (value.campaigns === null || (Array.isArray(value.campaigns) && value.campaigns.every(row)))
    && (value.sources === null || (Array.isArray(value.sources) && value.sources.every(row)));
}
