import assert from "node:assert/strict";
import test from "node:test";

import { getAnalyticsMetricDisplay, getAnalyticsRateDisplay, hasAvailableAnalyticsData, isAnalyticsDashboardData } from "./AnalyticsWidget";

test("isAnalyticsDashboardData přijme payload s contactStepQuality", () => {
  const payload = {
    reportingStatus: "ok",
    periodLabel: "Dnes",
    visits: 10,
    conversions: 2,
    conversionRate: 20,
    topSource: "Přímý vstup",
    sources: [{ label: "Přímý vstup", visits: 10, conversions: 2 }],
    bookingPageviews: 10,
    bookingActivity: {
      started: 7,
      service: 8,
      term: 5,
      contact: 4,
      submitted: 3,
      created: 2,
    },
    contactStepQuality: {
      started: 4,
      fieldFocus: 3,
      fieldInputStarted: 2,
      fieldError: 1,
      focusRate: 75,
      inputRate: 50,
      errorRate: 25,
    },
  } satisfies Record<string, unknown>;

  assert.equal(isAnalyticsDashboardData(payload), true);
  assert.equal(isAnalyticsDashboardData({ ...payload, reportingStatus: "partial" }), true);
  assert.equal(isAnalyticsDashboardData({ ...payload, conversionRate: null }), true);
});

test("isAnalyticsDashboardData odmítne payload bez contactStepQuality", () => {
  const payload = {
    reportingStatus: "ok",
    periodLabel: "Dnes",
    visits: 10,
    conversions: 2,
    conversionRate: 20,
    topSource: "Přímý vstup",
    sources: [{ label: "Přímý vstup", visits: 10, conversions: 2 }],
    bookingPageviews: 10,
    bookingActivity: {
      started: 7,
      service: 8,
      term: 5,
      contact: 4,
      submitted: 3,
      created: 2,
    },
  } satisfies Record<string, unknown>;

  assert.equal(isAnalyticsDashboardData(payload), false);
});

test("analytické UI odlišuje nedostupná data od skutečné nuly", () => {
  assert.equal(getAnalyticsMetricDisplay(0, true), "0");
  assert.equal(getAnalyticsMetricDisplay(0, false), "Nedostupné");
  assert.equal(getAnalyticsRateDisplay(0), "0 %");
  assert.equal(getAnalyticsRateDisplay(null), "Nedostupné");
});

test("analytické UI zachová dostupné skupiny i při chybě health sondy", () => {
  const data = {
    reportingStatus: "blocked", periodLabel: "Dnes", visits: 4, conversions: 1, conversionRate: 25,
    topSource: "Přímý vstup", sources: [], bookingPageviews: 0,
    bookingActivity: { started: 0, service: 0, term: 0, contact: 0, submitted: 0, created: 0 },
    contactStepQuality: { started: 0, fieldFocus: 0, fieldInputStarted: 0, fieldError: 0, focusRate: 0, inputRate: 0, errorRate: 0 },
    visitsAvailable: true, sourcesAvailable: false,
  } satisfies import("./AnalyticsWidget").AnalyticsDashboardData;
  assert.equal(hasAvailableAnalyticsData(data), true);
  assert.equal(hasAvailableAnalyticsData({ ...data, visitsAvailable: false }), false);
});
