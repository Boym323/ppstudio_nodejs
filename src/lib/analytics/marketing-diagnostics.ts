// Only aggregate, non-personal marketing diagnostics leave the reporting layer.
import { summarizeMetaAdAttribution } from "./meta-ad-attribution";
import type { MetaAdAttribution } from "./meta-ad-attribution-contract";
import { safeCampaign, sourceName } from "./marketing-labels";
export const MTM_KEYS = ["mtm_campaign", "mtm_source", "mtm_medium", "mtm_content", "mtm_placement", "mtm_cid", "mtm_adset", "mtm_ad"] as const;
type Counts = { visits: number; started: number; timeSelected: number; created: number };
export type MarketingDiagnostics = {
  rawVisits: number | null;
  excludedVisits: number | null;
  details: {
    metaAds?: MetaAdAttribution;
    campaigns: Array<{ label: string; rawVisits: number; filteredVisits: number; unresolvedVisits: number; total: Counts; direct: Counts; detail: Counts; other: Counts }>;
    tags: Array<{ key: string; visits: number; unresolved: number }>;
    sources: Array<{ label: string; rawVisits: number; filteredVisits: number; total: Counts }>;
    detailClicks: Array<{ label: string; visits: number; reservationClicked: number }>;
    ctas: Array<{ label: string; visits: number; timeSelected: number; created: number }>;
  } | null;
};
type Row = Record<string, unknown>;
export type MarketingVisit = { provider: string; operatingSystemCode: string; referrerType: string; referrerName: string; actionDetails: Row[] };
const counts = (): Counts => ({ visits: 0, started: 0, timeSelected: 0, created: 0 });
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function addVisit(count: Counts, started: boolean, time: boolean, created: boolean) {
  count.visits++;
  if (started) count.started++;
  if (time) count.timeSelected++;
  if (created) count.created++;
}
function safeUrl(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value, "https://ppstudio.cz");
    return url.hostname === "ppstudio.cz" || url.hostname === "www.ppstudio.cz" ? url : null;
  } catch { return null; }
}
function actionSlug(action: Row) {
  if (action.type !== "event" || action.eventCategory !== "Rezervace" || typeof action.eventName !== "string") return null;
  if (action.eventAction === "Vytvořena") return slug.test(action.eventName) ? action.eventName : null;
  if (action.eventAction !== "Čas vybrán") return null;
  return action.eventName.match(/^\d{4}-\d{2}-\d{2} \| \d{2}:\d{2}–\d{2}:\d{2} \| ([a-z0-9]+(?:-[a-z0-9]+)*)(?: \| \d+min)?$/)?.[1] ?? null;
}
function getMarketingVisitSignals(visit: MarketingVisit) {
  const actions = visit.actionDetails;
  return {
    started: actions.some(a => a.type === "event" && a.eventCategory === "Rezervace" && a.eventAction === "Rezervace zahájena"),
    time: actions.some(a => a.eventAction === "Čas vybrán" && actionSlug(a)),
    created: actions.some(a => a.eventAction === "Vytvořena" && actionSlug(a)),
  };
}

export function summarizeMarketingVisits(visits: MarketingVisit[], expectedFiltered: number | null): MarketingDiagnostics {
  const rawVisits = visits.length;
  const isExcluded = (visit: MarketingVisit) => visit.provider === "Facebook, Inc." && visit.operatingSystemCode === "LIN";
  const excludedVisits = visits.filter(isExcluded).length;
  if (expectedFiltered === null || rawVisits - excludedVisits !== expectedFiltered) return { rawVisits, excludedVisits: null, details: null };
  const tags = MTM_KEYS.map(key => ({ key, visits: 0, unresolved: 0 }));
  const campaigns = new Map<string, NonNullable<MarketingDiagnostics["details"]>["campaigns"][number]>();
  const ctas = new Map<string, NonNullable<MarketingDiagnostics["details"]>["ctas"][number]>();
  const sources = new Map<string, NonNullable<MarketingDiagnostics["details"]>["sources"][number]>();
  const detailClicks = new Map<string, NonNullable<MarketingDiagnostics["details"]>["detailClicks"][number]>();
  for (const visit of visits) {
    const urls = visit.actionDetails.filter(a => a.type === "action").map(a => safeUrl(a.url)).filter((u): u is URL => u !== null);
    let unresolved = false;
    for (const tag of tags) {
      const values = urls.flatMap(url => url.searchParams.getAll(tag.key));
      if (values.length > 0) tag.visits++;
      if (values.some(value => /\{\{|%7b%7b/i.test(value))) { tag.unresolved++; unresolved = true; }
    }
    const excluded = isExcluded(visit);
    const sourceType = ["campaign", "social", "socialnetwork", "search", "searchengine", "website", "direct"].includes(visit.referrerType.toLowerCase()) ? visit.referrerType.toLowerCase() : "other";
    const sourceLabel = sourceType === "direct" ? "direct" : `${sourceType} / ${sourceName(sourceType, visit.referrerName)}`;
    const source = sources.get(sourceLabel) ?? { label: sourceLabel, rawVisits: 0, filteredVisits: 0, total: counts() };
    const actions = visit.actionDetails;
    const { started, time, created } = getMarketingVisitSignals(visit);
    source.rawVisits++;
    if (!excluded) { source.filteredVisits++; addVisit(source.total, started, time, created); }
    sources.set(sourceLabel, source);
    if (sourceType === "campaign") {
      const label = safeCampaign(visit.referrerName);
      const row = campaigns.get(label) ?? { label, rawVisits: 0, filteredVisits: 0, unresolvedVisits: 0, total: counts(), direct: counts(), detail: counts(), other: counts() };
      row.rawVisits++;
      if (unresolved) row.unresolvedVisits++;
      if (!excluded) {
        row.filteredVisits++;
        addVisit(row.total, started, time, created);
        const entry = urls[0]?.pathname;
        const cohort = entry === "/rezervace" || entry === "/rezervace/" ? row.direct : /^\/sluzby\/[^/]+\/?$/.test(entry ?? "") ? row.detail : row.other;
        addVisit(cohort, started, time, created);
      }
      campaigns.set(label, row);
    }
    if (excluded) continue;
    const seen = new Map<string, { slug: string | null; time: boolean; created: boolean }>();
    const detailSeen = new Map<string, { slug: string; reservationClicked: boolean }>();
    for (const action of actions) {
      if (action.type === "event" && action.eventCategory === "CTA" && (action.eventAction === "Rezervace klik" || action.eventAction === "Detail služby klik") && typeof action.eventName === "string") {
        const parts = action.eventName.split(" | ");
        if (parts.length < 2 || parts.length > 3 || !/^[a-zA-ZÀ-ž0-9 _-]{1,40}$/.test(parts[0]) || !/^[a-zA-ZÀ-ž0-9 _-]{1,40}$/.test(parts[1]) || (parts.length === 3 && !slug.test(parts[2]))) continue;
        const label = parts.join(" | ");
        if (action.eventAction === "Detail služby klik") {
          if (parts[2] && !detailSeen.has(label)) detailSeen.set(label, { slug: parts[2], reservationClicked: false });
        } else {
          if (!seen.has(label)) seen.set(label, { slug: parts[2] ?? null, time: false, created: false });
          for (const entry of detailSeen.values()) if (entry.slug === parts[2]) entry.reservationClicked = true;
        }
      }
      const service = actionSlug(action);
      if (!service) continue;
      for (const entry of seen.values()) {
        if (entry.slug !== null && entry.slug !== service) continue;
        if (action.eventAction === "Čas vybrán") entry.time = true;
        if (action.eventAction === "Vytvořena") entry.created = true;
      }
    }
    for (const [label, entry] of detailSeen) {
      const row = detailClicks.get(label) ?? { label, visits: 0, reservationClicked: 0 };
      row.visits++;
      if (entry.reservationClicked) row.reservationClicked++;
      detailClicks.set(label, row);
    }
    for (const [label, entry] of seen) {
      const row = ctas.get(label) ?? { label, visits: 0, timeSelected: 0, created: 0 };
      row.visits++;
      if (entry.time) row.timeSelected++;
      if (entry.created) row.created++;
      ctas.set(label, row);
    }
  }
  return { rawVisits, excludedVisits, details: { metaAds: summarizeMetaAdAttribution(visits, getMarketingVisitSignals), sources: [...sources.values()].sort((a,b) => b.rawVisits - a.rawVisits || a.label.localeCompare(b.label)), detailClicks: [...detailClicks.values()].sort((a,b) => b.visits - a.visits || a.label.localeCompare(b.label)), campaigns: [...campaigns.values()].sort((a,b) => b.rawVisits - a.rawVisits || a.label.localeCompare(b.label)), tags, ctas: [...ctas.values()].sort((a,b) => b.visits - a.visits || a.label.localeCompare(b.label)) } };
}
