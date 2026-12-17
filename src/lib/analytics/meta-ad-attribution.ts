import { META_AD_REGISTRY, META_MTM_CAMPAIGNS, type MetaAd } from "./meta-ad-registry";
import { META_ATTRIBUTION_REASONS as reasons, type MetaAttributionReason as Reason, type MetaAdAttribution, type MetaAdCounts, type MetaAdRow } from "./meta-ad-attribution-contract";

type Row = Record<string, unknown>;
export type MetaAttributionVisit = {
  referrerType: string;
  referrerName: string;
  provider: string;
  operatingSystemCode: string;
  actionDetails: Row[];
};
type Resolution = { kind: "assigned"; ad: MetaAd } | { kind: "unassigned"; reason: Reason } | { kind: "outside" };

const byAd = new Map(META_AD_REGISTRY.map(row => [row.adId, row]));
const ID = /^120\d{15}$/;
const keys = ["mtm_cid", "mtm_adset", "mtm_ad"] as const;
const isMacro = (value: string) => /\{\{|%7b%7b/i.test(value);
const metaSources = new Set(["fb", "ig", "msg", "an", "meta", "facebook", "instagram", "messenger", "audience_network"]);
function isMetaSource(value: string) {
  const name = value.toLowerCase();
  return metaSources.has(name) || name === "{{site_source_name}}" ||
    /^(?:www\.|m\.|l\.|lm\.)?(?:facebook|instagram)\.com$/.test(name);
}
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
  const taggedCandidate = media.includes("paid_social") && (hasId || sources.some(isMetaSource));
  if (!knownCampaign && !taggedCandidate) return { kind: "outside" };
  if (ids.flat().some(isMacro)) return { kind: "unassigned", reason: "macro" };
  if (!hasId) return { kind: "unassigned", reason: "missing" };
  if (media.length !== 1 || media[0] !== "paid_social" || sources.length > 1 ||
      (sources.length === 1 && !isMetaSource(sources[0])) || ids.some(values => values.length !== 1 || !ID.test(values[0]))) {
    return { kind: "unassigned", reason: "incomplete" };
  }
  const [campaignId, adsetId, adId] = ids.map(values => values[0]);
  const ad = byAd.get(adId);
  if (!ad) return { kind: "unassigned", reason: "unknown" };
  if (ad.campaignId !== campaignId || ad.adsetId !== adsetId) return { kind: "unassigned", reason: "mismatch" };
  // Live may omit earlier actions. A visible tagged page is not necessarily
  // the landing page. Require explicit position 1, and reject a second
  // pageview claiming that position rather than crediting the wrong ad.
  const pages = visit.actionDetails.filter(action => action.type === "action");
  const isFirstPosition = (value: unknown) => value === 1 || value === "1";
  if (!isFirstPosition(pages[0]?.pageviewPosition) || pages.slice(1).some(action => isFirstPosition(action.pageviewPosition))) {
    return { kind: "unassigned", reason: "incomplete" };
  }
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

export function summarizeMetaAdAttribution(
  visits: readonly MetaAttributionVisit[],
  getSignals: (visit: MetaAttributionVisit) => { started: boolean; time: boolean; created: boolean },
): MetaAdAttribution {
  const campaigns = new Map<string, MetaAdRow>();
  const adsets = new Map<string, MetaAdRow>();
  const ads = new Map<string, MetaAdRow>();
  const unassigned = new Map<string, MetaAdRow>();
  const coverage = { rawVisits: 0, filteredVisits: 0, assignedRaw: 0, assignedFiltered: 0 };
  for (const visit of visits) {
    const resolution = resolveMetaAd(visit);
    if (resolution.kind === "outside") continue;
    const excluded = visit.provider === "Facebook, Inc." && visit.operatingSystemCode === "LIN";
    const { started, time, created } = getSignals(visit);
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

