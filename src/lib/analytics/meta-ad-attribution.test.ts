import assert from "node:assert/strict";
import test from "node:test";

import { summarizeMarketingVisits, type MarketingVisit } from "./marketing-diagnostics";
import { resolveMetaAd } from "./meta-ad-attribution";
import { isMetaAdAttribution } from "./meta-ad-attribution-contract";
import { META_AD_REGISTRY, type MetaAd } from "./meta-ad-registry";

const skin = META_AD_REGISTRY[0];
const voucher = META_AD_REGISTRY[1];
const story = META_AD_REGISTRY[2];
const event = (eventAction: string, eventName: string) => ({ type: "event", eventCategory: "Rezervace", eventAction, eventName });
const start = event("Rezervace zahájena", "Detail služby");
const time = event("Čas vybrán", "2027-01-06 | 16:00–17:00 | skin-balance | 60min");
const created = event("Vytvořena", "skin-balance");
const page = (url: string) => ({ type: "action", url });
function tagged(ad: MetaAd, path = "/sluzby", overrides: Record<string, string> = {}) {
  const params = new URLSearchParams({
    mtm_medium: "paid_social", mtm_source: "ig", mtm_cid: ad.campaignId,
    mtm_adset: ad.adsetId, mtm_ad: ad.adId, ...overrides,
  });
  return "https://ppstudio.cz" + path + "?" + params.toString();
}
function visit(actions: Record<string, unknown>[], overrides: Partial<MarketingVisit> = {}): MarketingVisit {
  let position = 0;
  return {
    provider: "Vodafone", operatingSystemCode: "IOS",
    referrerType: "campaign", referrerName: "ppstudio_meta_skin_balance",
    actionDetails: actions.map(action => action.type === "action" ? { pageviewPosition: ++position, ...action } : action), ...overrides,
  };
}

test("registr obsahuje jednoznačná reklamní ID, schválené popisky a konzistentní rodiče", () => {
  const ids = new Set<string>();
  const campaigns = new Map<string, string>();
  const adsets = new Map<string, string>();
  const labels = new Set<string>();
  for (const ad of META_AD_REGISTRY) {
    for (const id of [ad.campaignId, ad.adsetId, ad.adId]) assert.match(id, /^120\d{15}$/);
    assert.equal(ids.has(ad.adId), false);
    ids.add(ad.adId);
    const label = ad.campaign + " / " + ad.adset + " / " + ad.ad;
    assert.equal(labels.has(label), false);
    labels.add(label);
    const campaign = campaigns.get(ad.campaignId);
    if (campaign !== undefined) assert.equal(campaign, ad.campaign);
    campaigns.set(ad.campaignId, ad.campaign);
    const parent = adsets.get(ad.adsetId);
    if (parent !== undefined) assert.equal(parent, ad.campaignId + "|" + ad.adset);
    adsets.set(ad.adsetId, ad.campaignId + "|" + ad.adset);
  }
  assert.equal(new Set(campaigns.values()).size, campaigns.size);
  assert.equal(new Set(adsets.values()).size, adsets.size);
});

test("reklamní atribuce používá první stránku, deduplikuje události a sdílí denní filtr", () => {
  const visits = [
    visit([page(tagged(skin, "/sluzby")), start, time, time, created, created, page(tagged(voucher, "/vouchery"))]),
    visit([page(tagged(voucher, "/vouchery")), start], { referrerName: "ppstudio_meta_vouchery", provider: "Facebook, Inc." }),
    visit([page(tagged(story, "/vouchery")), created], { referrerName: "ppstudio_meta_vouchery" }),
    visit([page(tagged(skin)), start, created], { provider: "Facebook, Inc.", operatingSystemCode: "LIN" }),
    visit([page("/"), start], { referrerType: "direct", referrerName: "" }),
    visit([page("/rezervace?mtm_medium=paid_social"), start, time]),
  ];
  const report = summarizeMarketingVisits(visits, 5, new Set());
  const ads = report.details?.metaAds;
  assert.ok(ads);
  assert.equal(isMetaAdAttribution(ads), true);
  assert.deepEqual(ads.coverage, { rawVisits: 5, filteredVisits: 4, assignedRaw: 4, assignedFiltered: 3 });
  assert.equal(ads.campaigns.length, 2);
  assert.equal(ads.adsets.length, 2);
  assert.equal(ads.ads.length, 3);
  assert.deepEqual(ads.ads.find(row => row.label.endsWith(skin.ad)), {
    label: skin.campaign + " / " + skin.adset + " / " + skin.ad,
    rawVisits: 2, total: { visits: 1, started: 1, timeSelected: 1, created: 1 },
  });
  assert.deepEqual(ads.adsets.find(row => row.label.endsWith(voucher.adset))?.total, { visits: 2, started: 1, timeSelected: 0, created: 1 });
  assert.deepEqual(ads.unassigned[0]?.total, { visits: 1, started: 1, timeSelected: 1, created: 0 });
  assert.equal(ads.unassigned[0]?.reason, "missing");
  // Same visit cannot be credited again to the later ad.
  assert.equal(ads.ads.find(row => row.label.endsWith(voucher.ad))?.rawVisits, 1);
  assert.equal(JSON.stringify(ads).includes(skin.adId), false);
  assert.equal(JSON.stringify(ads).includes("https://"), false);
  assert.equal(summarizeMarketingVisits(visits, 6, new Set()).details, null);
});

test("neúplná, cizí a nekonzistentní ID se nepropíší jako reklama", () => {
  const unknown = "120000000000000001";
  const fixtures = [
    [visit([page("/?mtm_medium=paid_social"), page(tagged(skin))]), "missing"],
    [visit([page(tagged(skin, "/", { mtm_ad: "{{ad.id}}" }))]), "macro"],
    [visit([page(tagged(skin, "/", { mtm_ad: "{{ad" }))]), "macro"],
    [visit([page(tagged(skin, "/", { mtm_ad: "" }))]), "incomplete"],
    [visit([page(tagged(skin) + "&mtm_ad=" + skin.adId)]), "incomplete"],
    [visit([page(tagged(skin) + "&mtm_medium=paid_social")]), "incomplete"],
    [visit([page(tagged(skin, "/", { mtm_ad: unknown }))]), "unknown"],
    [visit([page(tagged(skin, "/", { mtm_adset: voucher.adsetId }))]), "mismatch"],
    [visit([page(tagged(skin, "/", { mtm_cid: voucher.campaignId }))]), "mismatch"],
    [visit([page(tagged(skin, "/", { mtm_medium: "email" }))]), "incomplete"],
    [visit([page(tagged(skin, "/", { mtm_source: "tiktok" }))]), "incomplete"],
    [visit([page(tagged(skin) + "&mtm_source=ig")]), "incomplete"],
    [visit([page("/?mtm_medium=paid_social&mtm_source=%7B%7Bsite_source_name%7D%7D")], { referrerName: "unknown_campaign" }), "missing"],
    [visit([page("https://other.example/?mtm_medium=paid_social"), page(tagged(skin))]), "missing"],
    [visit([page(tagged(skin))], { referrerType: "direct", referrerName: "" }), "incomplete"],
  ] as const;
  for (const [candidate, reason] of fixtures) {
    assert.deepEqual(resolveMetaAd(candidate), { kind: "unassigned", reason });
  }
  const ordinary = visit([page("/"), page(tagged(skin))], { referrerType: "direct", referrerName: "" });
  assert.deepEqual(resolveMetaAd(ordinary), { kind: "outside" });
  const unrelated = visit([page("/?mtm_medium=paid_social&mtm_source=tiktok")], { referrerName: "other_paid" });
  assert.deepEqual(resolveMetaAd(unrelated), { kind: "outside" });
  const visits = fixtures.map(([v]) => v);
  const result = summarizeMarketingVisits(visits, visits.length, new Set()).details?.metaAds;
  assert.ok(result);
  assert.equal(isMetaAdAttribution(result), true);
  assert.equal(result.coverage.assignedRaw, 0);
  assert.equal(result.ads.length, 0);
  assert.equal(result.unassigned.reduce((n, r) => n + r.rawVisits, 0), visits.length);
  assert.equal(JSON.stringify(result).includes(unknown), false);
});

test("klientský kontrakt odmítne neúplné a nekonzistentní součty", () => {
  const result = summarizeMarketingVisits([visit([page(tagged(skin)), start, time, created]), visit([page("/")])], 2, new Set()).details?.metaAds;
  assert.ok(result);
  assert.equal(isMetaAdAttribution(result), true);
  assert.equal(isMetaAdAttribution({ ...result, ads: [] }), false);
  assert.equal(isMetaAdAttribution({ ...result, campaigns: result.campaigns.map(r => ({ ...r, total: { ...r.total, created: 0 } })) }), false);
  assert.equal(isMetaAdAttribution({ ...result, unassigned: result.unassigned.map(r => ({ ...r, reason: "invalid" })) }), false);
  assert.equal(isMetaAdAttribution({ ...result, coverage: { ...result.coverage, assignedRaw: 3 } }), false);
});


test("neúplná nebo rozporná posloupnost stránek nesmí přiřadit pozdější reklamu", () => {
  const candidates = [
    visit([{ ...page(tagged(skin)), pageviewPosition: 2 }, start, created]),
    visit([{ ...page(tagged(skin)), pageviewPosition: undefined }, start]),
    visit([{ ...page(tagged(skin)), pageviewPosition: null }, created]),
    visit([page(tagged(skin)), { ...page(tagged(voucher)), pageviewPosition: 1 }, start, created]),
  ];
  for (const candidate of candidates) assert.deepEqual(resolveMetaAd(candidate), { kind: "unassigned", reason: "incomplete" });
  assert.equal(resolveMetaAd(visit([{ ...page(tagged(skin)), pageviewPosition: "1" }, start, created])).kind, "assigned");
  const report = summarizeMarketingVisits(candidates, candidates.length, new Set()).details?.metaAds;
  assert.ok(report);
  assert.equal(report.coverage.assignedRaw, 0);
  assert.equal(report.unassigned[0]?.rawVisits, candidates.length);
  assert.equal(report.unassigned[0]?.total.created, 3);
  assert.equal(isMetaAdAttribution(report), true);
});
