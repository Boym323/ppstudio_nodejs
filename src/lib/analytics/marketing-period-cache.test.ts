import assert from "node:assert/strict";
import test from "node:test";

import { createMarketingPeriodCache } from "./marketing-period-cache";
import { getMarketingPeriodRange, type MarketingPeriodReport } from "./marketing-period";

const range = getMarketingPeriodRange("2026-12-16", 7);
const totals = { label: "Celkem", rawVisits: 8, filteredVisits: 7, started: 2, timeSelected: 1, created: 1 };
const ok: MarketingPeriodReport = { ...range, status: "ok", totals, campaigns: [], sources: [{ ...totals, label: "Přímý vstup" }] };
const partial: MarketingPeriodReport = { ...ok, status: "partial", campaigns: null };
const error: MarketingPeriodReport = { ...range, status: "error", totals: null, campaigns: null, sources: null };

test("částečný report a výpadek se neukládají, následující volání ihned obnoví úplný report", async () => {
  let now = 0;
  let calls = 0;
  const cache = createMarketingPeriodCache({ ttlMs: 300, now: () => now });
  const load = (report: MarketingPeriodReport) => async () => { calls++; return report; };
  assert.equal(await cache.get("site/7", load(partial)), partial);
  assert.equal(await cache.get("site/7", load(error)), error);
  assert.equal(await cache.get("site/7", load(ok)), ok);
  assert.equal(await cache.get("site/7", load(error)), ok);
  assert.equal(calls, 3);

  now = 300;
  assert.equal(await cache.get("site/7", load(partial)), partial);
  assert.equal(await cache.get("site/7", load(error)), error);
  const updated = { ...ok, totals: { ...totals, started: 3 } };
  assert.equal(await cache.get("site/7", load(updated)), updated);
  assert.equal(await cache.get("site/7", load(error)), updated);
  assert.equal(calls, 6);
});
test("souběžné požadavky stejného klíče sdílejí načtení, jiné klíče nikoliv", async () => {
  const cache = createMarketingPeriodCache();
  let calls = 0;
  let finish!: (value: MarketingPeriodReport) => void;
  const load = () => { calls++; return new Promise<MarketingPeriodReport>(resolve => { finish = resolve; }); };
  const first = cache.get("site/7", load);
  const second = cache.get("site/7", load);
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(await cache.get("site/30", async () => partial), partial);
  finish(ok);
  assert.equal(await first, ok);
  assert.equal(await second, ok);
  assert.equal(await cache.get("other/7", async () => error), error);
});
test("odmítnutý loader lze zopakovat a cache má omezenou velikost", async () => {
  const cache = createMarketingPeriodCache({ maxEntries: 1 });
  await assert.rejects(cache.get("a", async () => { throw new Error("offline"); }));
  assert.equal(await cache.get("a", async () => ok), ok);
  assert.equal(await cache.get("b", async () => ok), ok);
  assert.equal(await cache.get("a", async () => partial), partial);
});
