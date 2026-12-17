import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { summarizeBookingSequence } from "@/lib/analytics/booking-sequence";

import { BookingSequenceOverview, getAnalyticsMetricDisplay, getAnalyticsRateDisplay, hasAvailableAnalyticsData, isAnalyticsDashboardData } from "./AnalyticsWidget";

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

test("sekvence nezobrazuje procenta ani při neodhalené ztrátě koncové události", () => {
  const page = { type: "action", url: "https://ppstudio.cz/rezervace", pageviewPosition: 1, idpageview: "page", timestamp: 100 };
  const event = (eventAction: string, eventName: string, timestamp: number) => ({
    type: "event", eventCategory: "Rezervace", eventAction, eventName, timestamp,
    pageviewPosition: 1, idpageview: "page",
  });
  const full = [
    page,
    event("Služba vybrána", "skin-balance", 101),
    event("Čas vybrán", "2027-01-06 | 16:00–17:00 | skin-balance | 60min", 102),
    event("Kontakt zahájen", "skin-balance", 103),
    event("Odeslána rezervace", "skin-balance", 104),
    event("Vytvořena", "skin-balance", 105),
  ];
  const completeObserved = summarizeBookingSequence([{ actionDetails: full }]);
  assert.equal(completeObserved.steps.created, 1);

  const missingLast = summarizeBookingSequence([{ actionDetails: full.slice(0, -1) }]);
  assert.equal(missingLast.invalidVisits, 0);
  assert.equal(missingLast.unlinkedVisits, 0);
  assert.deepEqual(missingLast.steps, { opened: 1, service: 1, time: 1, contact: 1, submitted: 1, created: 0 });

  for (const data of [completeObserved, missingLast]) {
    const html = renderToStaticMarkup(createElement(BookingSequenceOverview, { data }));
    assert.match(html, /Úplnost událostí Matomo nelze ověřit/);
    assert.match(html, /pouze pozorované počty/);
    assert.match(html, /Vytvoření rezervace/);
    assert.doesNotMatch(html, /\d\s*%|doložený přechod/);
  }
});

test("sekvence nezobrazuje procenta ani při chybějící mezilehlé události", () => {
  const page = { type: "action", url: "https://ppstudio.cz/rezervace", pageviewPosition: 1, idpageview: "page", timestamp: 100 };
  const event = (eventAction: string, timestamp: number) => ({
    type: "event", eventCategory: "Rezervace", eventAction, eventName: "skin-balance", timestamp,
    pageviewPosition: 1, idpageview: "page",
  });
  const data = summarizeBookingSequence([{ actionDetails: [
    page, event("Služba vybrána", 101), event("Kontakt zahájen", 103),
    event("Odeslána rezervace", 104), event("Vytvořena", 105),
  ] }]);
  assert.equal(data.invalidVisits, 0);
  assert.equal(data.unlinkedVisits, 1);
  assert.deepEqual(data.steps, { opened: 1, service: 1, time: 0, contact: 0, submitted: 0, created: 0 });
  const html = renderToStaticMarkup(createElement(BookingSequenceOverview, { data }));
  assert.match(html, /Úplnost událostí Matomo nelze ověřit/);
  assert.match(html, /návštěvy s nenavázaným krokem/);
  assert.doesNotMatch(html, /\d\s*%|doložený přechod/);
});
