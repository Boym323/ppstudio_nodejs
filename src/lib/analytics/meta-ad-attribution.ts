import { META_AD_REGISTRY, META_MTM_CAMPAIGNS, type MetaAd } from "./meta-ad-registry";

type Row = Record<string, unknown>;
export type MetaAttributionVisit = {
  referrerType: string;
  referrerName: string;
  provider: string;
  operatingSystemCode: string;
  actionDetails: Row[];
};
export type MetaAdCounts = { visits: number; started: number; timeSelected: number; created: number };
export type MetaAdRow = { label: string; rawVisits: number; total: MetaAdCounts };
const reasons = {
  missing: "Chybějící reklamní ID",
  macro: "Nerozbalené makro ID",
  incomplete: "Neúplná nebo neplatná ID / medium",
  unknown: "Reklama mimo ověřený registr",
  mismatch: "Nesoulad reklamy, sestavy a kampaně",
} as const;
type Reason = keyof typeof reasons;
export type MetaAdAttribution = {
  coverage: { rawVisits: number; filteredVisits: number; assignedRaw: number; assignedFiltered: number };
  campaigns: MetaAdRow[];
  adsets: MetaAdRow[];
  ads: MetaAdRow[];
  unassigned: Array<MetaAdRow & { reason: Reason }>;
};
type Resolution = { kind: "assigned"; ad: MetaAd } | { kind: "unassigned"; reason: Reason } | { kind: "outside" };

const byAd = new Map(META_AD_REGISTRY.map(row => [row.adId, row]));
const ID = /^120\d{15}$/;
const keys = ["mtm_cid", "mtm_adset", "mtm_ad"] as const;
const isMacro = (value: string) => /\{\{|%7b%7b/i.test(value);
const metaSources = new Set(["fb", "ig", "msg", "an", "meta", "facebook", "instagram", "messenger", "audience_network"]);
const emptyCounts = (): MetaAdCounts => ({ visits: 0, started: 0, timeSelected: 0, created: 0 });
function landingUrl(actions: Row[]): URL | null {
  // First recorded pageview only. Do not select a later page if the first
  // is absent or invalid; doing that would credit earlier actions to a new ad.
  const first = actions.find(action => action.type === "action");
  if (typeof first?.url !== "string" || !first.url.trim()) return null;
  try {
    const url = new URL(first.url, "https://ppstudio.cz");
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username && !url.password && (url.hostname === "ppstudio.cz" || url.hostname === "www.ppstudio.cz") ? url : null;
  } catch { return null; }
}

export function resolveMetaAd(visit: MetaAttributionVisit): Resolution {
  const url = landingUrl(visit.actionDetails);
  const knownCampaign = visit.referrerType.toLowerCase() === "campaign" && META_MTM_CAMPAIGNS.has(visit.referrerName);
  const media = url?.searchParams.getAll("mtm_medium") ?? [];
  const sources = url?.searchParams.getAll("mtm_source") ?? [];
  const ids = keys.map(key => url?.searchParams.getAll(key) ?? []);
  const hasId = ids.some(values => values.length > 0);
  // Meta candidates are a diagnostic cohort, not proof of an authentic ad click.
  const taggedCandidate = media.includes("paid_social") && (hasId || sources.some(source => metaSources.has(source.toLowerCase())));
  if (!knownCampaign && !taggedCandidate) return { kind: "outside" };
  if (ids.flat().some(isMacro)) return { kind: "unassigned", reason: "macro" };
  if (!hasId) return { kind: "unassigned", reason: "missing" };
  if (media.length !== 1 || media[0] !== "paid_social" || ids.some(values => values.length !== 1 || !ID.test(values[0]))) {
    return { kind: "unassigned", reason: "incomplete" };
  }
  const [campaignId, adsetId, adId] = ids.map(values => values[0]);
  const ad = byAd.get(adId);
  if (!ad) return { kind: "unassigned", reason: "unknown" };
  if (ad.campaignId !== campaignId || ad.adsetId !== adsetId) return { kind: "unassigned", reason: "mismatch" };
  if (visit.referrerType.toLowerCase() !== "campaign") return { kind: "unassigned", reason: "incomplete" };
  return { kind: "assigned", ad };
}

function addRow(map: Map<string, MetaAdRow>, key: string, label: string, excluded: boolean, started: boolean, time: boolean, created: boolean) {
  const row = map.get(key) ?? { label, rawVisits: 0, total: emptyCounts() };
  row.rawVisits++;
  if (!excluded) {
    row.total.visits++;
    if (started) row.total.started++;
    if (time) row.total.timeSelected++;
    if (created) row.total.created++;
  }
  map.set(key, row);
}

export function summarizeMetaAdAttribution(visits: readonly MetaAttributionVisit[]): MetaAdAttribution {
  const campaigns = new Map<string, MetaAdRow>();
  const adsets = new Map<string, MetaAdRow>();
  const ads = new Map<string, MetaAdRow>();
  const unassigned = new Map<string, MetaAdRow>();
  const coverage = { rawVisits: 0, filteredVisits: 0, assignedRaw: 0, assignedFiltered: 0 };
  for (const visit of visits) {
    const resolution = resolveMetaAd(visit);
    if (resolution.kind === "outside") continue;
    const excluded = visit.provider === "Facebook, Inc." && visit.operatingSystemCode === "LIN";
    // Same visit-based independent signals; never count repeated events twice.
    const action = (name: string) => visit.actionDetails.some(row => row.type === "event" && row.eventCategory === "Rezervace" &&
      (row.eventAction === name || row.eventAction === "Rezervace / " + name));
    const started = action("Rezervace zahájena");
    const time = action("Čas vybrán");
    const created = action("Vytvořena");
    coverage.rawVisits++;
    if (!excluded) coverage.filteredVisits++;
    if (resolution.kind === "assigned") {
      coverage.assignedRaw++;
      if (!excluded) coverage.assignedFiltered++;
      const ad = resolution.ad;
      addRow(campaigns, ad.campaignId, ad.campaign, excluded, started, time, created);
      addRow(adsets, ad.adsetId, ad.campaign + " / " + ad.adset, excluded, started, time, created);
      addRow(ads, ad.adId, ad.campaign + " / " + ad.adset + " / " + ad.ad, excluded, started, time, created);
    } else {
      addRow(unassigned, resolution.reason, reasons[resolution.reason], excluded, started, time, created);
    }
  }
  const sort = (map: Map<string, MetaAdRow>) => [...map.values()].sort((a,b) => b.rawVisits - a.rawVisits || a.label.localeCompare(b.label, "cs"));
  return {
    coverage,
    campaigns: sort(campaigns), adsets: sort(adsets), ads: sort(ads),
    unassigned: (Object.keys(reasons) as Reason[]).flatMap(reason => {
      const row = unassigned.get(reason);
      return row ? [{ ...row, reason }] : [];
    }),
  };
}

export function isMetaAdAttribution(value: unknown): value is MetaAdAttribution {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (!record(value) || !record(value.coverage)) return false;
  const { rawVisits, filteredVisits, assignedRaw, assignedFiltered } = value.coverage;
  if (!count(rawVisits) || !count(filteredVisits) || !count(assignedRaw) || !count(assignedFiltered) ||
      filteredVisits > rawVisits || assignedRaw > rawVisits || assignedFiltered > filteredVisits ||
      assignedFiltered > assignedRaw || rawVisits - assignedRaw < filteredVisits - assignedFiltered) return false;
  const row = (v: unknown): v is MetaAdRow => {
    if (!record(v) || typeof v.label !== "string" || !count(v.rawVisits) || !record(v.total)) return false;
    const { visits, started, timeSelected, created } = v.total;
    return count(visits) && count(started) && count(timeSelected) && count(created) &&
      visits <= v.rawVisits && started <= visits && timeSelected <= visits && created <= visits;
  };
  function validRows(v: unknown, raw: number, filtered: number) {
    return Array.isArray(v) && v.every(row) && new Set(v.map(r => r.label)).size === v.length &&
      v.reduce((sum, r) => sum + r.rawVisits, 0) === raw && v.reduce((sum, r) => sum + r.total.visits, 0) === filtered;
  }
  return validRows(value.campaigns, assignedRaw, assignedFiltered) &&
    validRows(value.adsets, assignedRaw, assignedFiltered) &&
    validRows(value.ads, assignedRaw, assignedFiltered) &&
    validRows(value.unassigned, rawVisits - assignedRaw, filteredVisits - assignedFiltered) &&
    Array.isArray(value.unassigned) && value.unassigned.every(r => Object.prototype.hasOwnProperty.call(reasons, r.reason) && r.label === reasons[r.reason as Reason]) &&
    new Set(value.unassigned.map(r => r.reason)).size === value.unassigned.length;
}
