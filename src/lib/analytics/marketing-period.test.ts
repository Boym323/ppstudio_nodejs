import assert from "node:assert/strict";
import test from "node:test";

import { getMarketingPeriodRange, isMarketingPeriodReport, summarizeMarketingPeriod, MARKETING_METRICS, type MarketingMetric, type MarketingScopePayload } from "./marketing-period";

function scope(n: number, campaign: number, search: number): MarketingScopePayload {
  const direct = n - campaign - search;
  return {
    summary: { value: String(n) },
    channels: [
      { label: "Kampaně", segment: "referrerType==campaign", nb_visits: campaign },
      { label: "Přímý vstup", segment: "referrerType==direct", nb_visits: direct },
      { label: "Vyhledávače", segment: "referrerType==search", nb_visits: search },
    ],
    campaigns: campaign ? [{ label: "ppstudio_meta_skin_balance", nb_visits: campaign }] : [],
    search: search ? [{ label: "Google", nb_visits: search }] : [],
    social: [],
    websites: [],
  };
}
function fixture(): Record<MarketingMetric, MarketingScopePayload> {
  return {
    rawVisits: scope(20, 10, 4),
    filteredVisits: scope(18, 8, 4),
    started: scope(7, 3, 2),
    timeSelected: scope(5, 2, 1),
    created: scope(2, 1, 0),
  };
}
const range = getMarketingPeriodRange("2026-12-16", 7);
test("marketingová období používají ukončené kalendářní dny včetně přechodu roku a DST", () => {
  assert.deepEqual(range, { days: 7, startDate: "2026-12-09", endDate: "2026-12-15" });
  assert.deepEqual(getMarketingPeriodRange("2027-01-03", 30), { days: 30, startDate: "2026-12-04", endDate: "2027-01-02" });
  assert.deepEqual(getMarketingPeriodRange("2026-03-30", 7), { days: 7, startDate: "2026-03-23", endDate: "2026-03-29" });
  assert.throws(() => getMarketingPeriodRange("2026-02-30", 7));
});
test("agregovaný report spojuje všech pět kohort bez dvojího započítání zdrojů", () => {
  const report = summarizeMarketingPeriod(range, fixture());
  assert.equal(report.status, "ok");
  assert.equal(isMarketingPeriodReport(report), true);
  assert.deepEqual(report.totals, { label: "Celkem", rawVisits: 20, filteredVisits: 18, started: 7, timeSelected: 5, created: 2 });
  assert.deepEqual(report.campaigns, [{ label: "ppstudio_meta_skin_balance", rawVisits: 10, filteredVisits: 8, started: 3, timeSelected: 2, created: 1 }]);
  assert.equal(report.sources?.find(x => x.label === "Vyhledávače / google")?.started, 2);
  for (const key of MARKETING_METRICS) assert.equal(report.sources?.reduce((n, row) => n + row[key], 0), report.totals?.[key]);
});
test("neznámé kampaně jsou skryty a nulové počty jsou odlišeny od nedostupných", () => {
  const payloads = fixture();
  for (const key of MARKETING_METRICS) {
    const rows = payloads[key].campaigns as Array<{ label: string; nb_visits: number }>;
    payloads[key].campaigns = rows.map(row => ({ ...row, label: "Synthetic_Person" }));
  }
  const report = summarizeMarketingPeriod(range, payloads);
  assert.equal(report.status, "ok");
  assert.equal(report.campaigns?.[0]?.label, "Ostatní / skryto");
  assert.equal(JSON.stringify(report).includes("Synthetic_Person"), false);
  assert.equal(report.sources?.find(x => x.label === "Vyhledávače / google")?.created, 0);
  const empty = Object.fromEntries(MARKETING_METRICS.map(key => [key, scope(0, 0, 0)])) as Record<MarketingMetric, MarketingScopePayload>;
  assert.deepEqual(summarizeMarketingPeriod(range, empty).campaigns, []);
  assert.equal(summarizeMarketingPeriod(range, empty).status, "ok");
});
test("výpadky, duplicity, ořez a nesoulad kohort nezpůsobí falešnou nulu", () => {
  for (const broken of [
    null, [],
    [{ label: "Others", nb_visits: 8 }],
    [{ label: "ppstudio_meta_skin_balance", nb_visits: 4 }, { label: "ppstudio_meta_skin_balance", nb_visits: 4 }],
  ]) {
    const p = fixture();
    p.filteredVisits.campaigns = broken;
    const r = summarizeMarketingPeriod(range, p);
    assert.equal(r.status, "partial");
    assert.equal(r.campaigns, null);
    assert.equal(r.totals?.filteredVisits, 18);
  }
  const p = fixture();
  p.filteredVisits.search = null;
  assert.equal(summarizeMarketingPeriod(range, p).sources, null);
  p.filteredVisits.summary = { value: 21 };
  assert.equal(summarizeMarketingPeriod(range, p).status, "error");
  assert.equal(summarizeMarketingPeriod(range, p).totals, null);
  assert.equal(isMarketingPeriodReport({ ...summarizeMarketingPeriod(range, fixture()), totals: { label: "Celkem", rawVisits: 0 } }), false);
});
