import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.ADMIN_OWNER_PASSWORD ??= "change-me-owner";
process.env.ADMIN_STAFF_EMAIL ??= "staff@example.com";
process.env.ADMIN_STAFF_PASSWORD ??= "change-me-staff";
process.env.EMAIL_DELIVERY_MODE ??= "log";
process.env.MATOMO_URL = "https://matomo.example.test";
process.env.MATOMO_SITE_ID = "1";
process.env.MATOMO_AUTH_TOKEN = "synthetic-test-token";

const originalFetch = global.fetch;

const trafficSegment = "provider!=Facebook%2C%20Inc.,operatingSystemCode!=LIN";

function getEventSegment(url: URL) {
  const segment = url.searchParams.get("segment");
  assert.ok(segment === trafficSegment || segment?.startsWith(`${trafficSegment};`), "Všechny reporty musí mít stejný návštěvní segment");
  return segment === trafficSegment ? null : segment!.slice(trafficSegment.length + 1);
}

afterEach(() => {
  global.fetch = originalFetch;
});

function getTodayInPrague() {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Prague", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function getTodayVisitTimestamp() {
  return Date.parse(`${getTodayInPrague()}T10:00:00Z`) / 1_000;
}

test("getDashboardAnalytics odděluje pageviewy a počítá události z návštěv, ne z počtu událostí", async () => {
  let segmentAvailable = true;
  let pageUrlsAvailable = true;
  let goalAvailable = true;
  let availabilityNamePage: Array<Record<string, unknown>> = [{ label: "lash-lifting | 2026-12-16 | 60min", nb_events: 5, avg_event_value: "4.5" }];
  const visibleName = { label: "skin-balance | 2026-12-16 | 60min", nb_events: 1 };
  let visibleBreakdown: Record<string, unknown> = { nb_events: 1, subtable: [visibleName] };
  let eventReportScope: Record<string, string> | null = null;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input.toString();
    const url = new URL(rawUrl);
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    assert.equal(url.searchParams.has("token_auth"), false);
    assert.equal(new URLSearchParams(String(init?.body)).get("token_auth"), "synthetic-test-token");
    assert.equal(init?.method, "POST");
    assert.equal(init?.cache, "no-store");
    const method = url.searchParams.get("method");

    if (method === "VisitsSummary.get") {
      const segment = getEventSegment(url);
      if (segment) {
        assert.equal(url.searchParams.get("columns"), "nb_visits");
        if (segment === "eventCategory==Rezervace") return Response.json({ nb_visits: 1 });
        assert.match(segment, /^eventCategory==Rezervace;/);
        if (segment.includes("Diagnostika%20v%C3%BDb%C4%9Bru%20term%C3%ADnu%20aktivn%C3%AD")) {
          return Response.json({ nb_visits: 1 });
        }
        const actions = segment.split(";")[1].split(",").map(
          (entry) => decodeURIComponent(entry.replace(/^eventAction==/, "")),
        );
        const counts = new Map([
          ["Rezervace zahájena", 7],
          ["Služba vybrána", 6],
          ["Čas vybrán", 3],
          ["Kontakt zahájen", 4],
          ["Odeslána rezervace", 2],
          ["Vytvořena", 1],
          ["Kontakt pole fokus", 3],
          ["Kontaktní pole zahájeno", 2],
          ["Kontakt pole chyba", 0],
        ]);
        const action = actions[1];
        assert.ok(counts.has(action), `Neočekávaná akce ${action}`);
        assert.equal(actions[0], `Rezervace / ${action}`);
        if (action === "Služba vybrána") {
          assert.deepEqual(actions.slice(2), ["Rezervace / Služba předvyplněna", "Služba předvyplněna"]);
          if (!segmentAvailable) return Response.json({ result: "error", message: "Segment unavailable" });
          return Response.json({ value: "6" });
        }
        assert.equal(actions.length, 2);
        return Response.json({ nb_visits: counts.get(action) });
      }
      return new Response(
        JSON.stringify({
          nb_visits: 10,
        }),
        { status: 200 },
      );
    }

    if (method === "Live.getLastVisitsDetails") {
      assert.equal(url.searchParams.get("filter_offset"), "0");
      assert.equal(url.searchParams.get("date"), getTodayInPrague());
      const event = (eventAction: string) => ({ type: "event", eventCategory: "Rezervace", eventAction });
      return Response.json([{ idVisit: 1, lastActionTimestamp: getTodayVisitTimestamp(), actionDetails: [
        event("Diagnostika výběru termínu aktivní"), event("Datum vybráno"), event("Počet nabídnutých časů"),
        event("Nabídka časů zobrazena"), event("Čas vybrán"),
      ] }]);
    }

    if (method === "Events.getAction") {
      assert.equal(url.searchParams.get("idSite"), "1");
      assert.equal(url.searchParams.get("period"), "day");
      assert.equal(url.searchParams.get("date"), getTodayInPrague());
      assert.equal(url.searchParams.get("language"), "en");
      eventReportScope = Object.fromEntries(["idSite", "period", "date", "segment", "language"].map((key) => [key, url.searchParams.get(key) ?? ""]));
      return Response.json([
        { label: "Počet nabídnutých časů", idsubdatatable: 27, nb_events: 205, avg_event_value: "3.5", subtable: Array.from({ length: 100 }, (_, index) => ({ label: `skin-balance-${index} | 2026-12-16 | 60min`, nb_events: 2, avg_event_value: "3.5" })) },
        { label: "Nabídka časů zobrazena", ...visibleBreakdown },
        { label: "Čas vybrán", nb_events: 1, subtable: [{ label: "2026-12-16 | 09:00–10:00 | skin-balance | 60min", nb_events: 1 }] },
      ]);
    }

    if (method === "Events.getNameFromActionId") {
      if (url.searchParams.get("idSubtable") === "28") {
        assert.equal(url.searchParams.get("filter_offset"), "0");
        assert.ok(eventReportScope);
        for (const [key, value] of Object.entries(eventReportScope)) assert.equal(url.searchParams.get(key), value);
        return Response.json([visibleName]);
      }
      assert.equal(url.searchParams.get("idSubtable"), "27");
      assert.equal(url.searchParams.get("filter_limit"), "100");
      assert.equal(url.searchParams.get("filter_offset"), "100");
      assert.ok(eventReportScope);
      for (const [key, value] of Object.entries(eventReportScope)) assert.equal(url.searchParams.get(key), value, `${key} musí odpovídat Events.getAction`);
      return Response.json(availabilityNamePage);
    }

    if (method === "Events.getCategory") {
      assert.fail("Dashboard nesmí počítat návštěvy ze souhrnu událostí");
    }

    if (method === "Goals.get") {
      assert.equal(url.searchParams.get("idGoal"), "1");
      if (!goalAvailable) return Response.json({ result: "error", message: "Goal unavailable" });

      return new Response(
        JSON.stringify({
          nb_conversions: 3,
          conversion_rate: "30%",
          revenue: 2400,
        }),
        { status: 200 },
      );
    }

    if (method === "Actions.getPageUrls") {
      assert.equal(url.searchParams.get("flat"), "1");
      if (!pageUrlsAvailable) return Response.json({ result: "error", message: "Report unavailable" });

      return new Response(
        JSON.stringify([
          { label: "/rezervace", nb_hits: 4 },
          { label: "/rezervace/?service=lash-lifting", nb_hits: 3 },
          { label: "https://ppstudio.cz/rezervace/?placement=Facebook_Mobile_Reels", nb_hits: 3 },
          { label: "/rezervace/storno/[token]", nb_hits: 99 },
        ]),
        { status: 200 },
      );
    }

    if (method === "Referrers.getReferrerType") {
      assert.equal(url.searchParams.get("idGoal"), "1");
      return new Response(
        JSON.stringify([{ label: "Direct Entry", nb_visits: 10, nb_conversions: 3 }]),
        { status: 200 },
      );
    }

    if (method === "Referrers.getCampaigns") {
      assert.equal(url.searchParams.get("idGoal"), "1");
      return new Response(JSON.stringify([]), { status: 200 });
    }

    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch;

  const { getDashboardAnalytics } = await import("./matomo");
  const analytics = await getDashboardAnalytics();

  assert.equal(analytics.reportingStatus, "ok");
  assert.equal(analytics.bookingPageviews, 10);
  assert.deepEqual(analytics.bookingActivity, {
    started: 7,
    service: 6,
    term: 3,
    contact: 4,
    submitted: 2,
    created: 1,
  });
  assert.equal(analytics.conversions, 3);
  assert.equal(analytics.conversionRate, 30);
  assert.deepEqual(analytics.sources, [
    { label: "Přímý vstup", visits: 10, conversions: 3 },
  ]);
  assert.deepEqual(analytics.contactStepQuality, {
    started: 4,
    fieldFocus: 3,
    fieldInputStarted: 2,
    fieldError: 0,
    focusRate: 75,
    inputRate: 50,
    errorRate: 0,
  });
  assert.equal(analytics.availabilityDiagnostics.available, true);
  assert.equal(analytics.availabilityDiagnostics.coverageStatus, "active");
  assert.equal(analytics.availabilityDiagnostics.averageOfferedTimes, 3.5);
  assert.equal(analytics.availabilityDiagnostics.services?.length, 102);
  assert.deepEqual(analytics.availabilityDiagnostics.services?.find((row) => row.service === "lash-lifting"), {
    service: "lash-lifting", durationMinutes: 60, averageOfferedTimes: 4.5, offeredEvents: 5, visibleEvents: 0, selectedTimeEvents: 0,
  });
  assert.deepEqual(analytics.availabilityDiagnostics.services?.find((row) => row.service === "skin-balance-99"), {
    service: "skin-balance-99", durationMinutes: 60, averageOfferedTimes: 3.5, offeredEvents: 2, visibleEvents: 0, selectedTimeEvents: 0,
  });
  assert.equal(analytics.availabilityDiagnostics.services?.find((row) => row.service === "skin-balance")?.visibleEvents, 1);

  availabilityNamePage = [{ label: "skin-balance-0 | 2026-12-16 | 60min", nb_events: 2 }];
  const duplicateAvailabilityPage = await getDashboardAnalytics();
  assert.equal(duplicateAvailabilityPage.availabilityDiagnostics.available, true);
  assert.equal(duplicateAvailabilityPage.availabilityDiagnostics.coverageStatus, "partial");
  assert.equal(duplicateAvailabilityPage.availabilityDiagnostics.services, null);

  availabilityNamePage = [];
  const incompleteAvailabilityPage = await getDashboardAnalytics();
  assert.equal(incompleteAvailabilityPage.availabilityDiagnostics.available, true);
  assert.equal(incompleteAvailabilityPage.availabilityDiagnostics.coverageStatus, "partial");
  assert.equal(incompleteAvailabilityPage.availabilityDiagnostics.services, null);
  availabilityNamePage = [{ label: "Others", nb_events: 5 }];
  const truncatedBreakdown = await getDashboardAnalytics();
  assert.equal(truncatedBreakdown.availabilityDiagnostics.available, true);
  assert.equal(truncatedBreakdown.availabilityDiagnostics.coverageStatus, "partial");
  assert.equal(truncatedBreakdown.availabilityDiagnostics.services, null);
  assert.equal(truncatedBreakdown.availabilityDiagnostics.averageOfferedTimes, null);
  assert.equal(truncatedBreakdown.availabilityDiagnostics.availabilityVisible, 1);
  assert.equal(truncatedBreakdown.availabilityDiagnostics.visibleWithoutTimeRate, 0);
  availabilityNamePage = [{ label: "lash-lifting | 2026-12-16 | 60min", nb_events: 5, avg_event_value: "4.5" }];

  for (const [scenario, actionRow] of Object.entries({
    "nesouhlasí součet krátké podtabulky": { nb_events: 2, subtable: [visibleName] },
    "duplicitní název při shodném součtu": { nb_events: 2, subtable: [visibleName, visibleName] },
    "chybějící podtabulka": { nb_events: 1 },
    "prázdná podtabulka s událostmi": { nb_events: 1, subtable: [] },
    "chybějící součet akce": { subtable: [visibleName] },
    "neplatný počet v podtabulce": { nb_events: 1, subtable: [{ ...visibleName, nb_events: 0.5 }] },
    "neplatná struktura podtabulky": { nb_events: 0, subtable: {} },
    "nesouhlasí součet delší rozbalené podtabulky": {
      nb_events: 100,
      subtable: Array.from({ length: 101 }, (_, index) => ({ ...visibleName, label: `sluzba-${index} | 2026-12-16 | 60min` })),
    },
  })) {
    visibleBreakdown = actionRow;
    const report = await getDashboardAnalytics();
    assert.equal(report.availabilityDiagnostics.coverageStatus, "partial", scenario);
    assert.equal(report.availabilityDiagnostics.services, null, scenario);
    assert.equal(report.availabilityDiagnostics.availabilityVisible, 1, scenario);
  }
  visibleBreakdown = { nb_events: "0", subtable: [] };
  const emptyBreakdown = await getDashboardAnalytics();
  assert.equal(emptyBreakdown.availabilityDiagnostics.coverageStatus, "active");
  assert.equal(emptyBreakdown.availabilityDiagnostics.services?.find((row) => row.service === "skin-balance")?.visibleEvents, 0);
  visibleBreakdown = { nb_events: 1, idsubdatatable: 28 };
  const lazyBreakdown = await getDashboardAnalytics();
  assert.equal(lazyBreakdown.availabilityDiagnostics.coverageStatus, "active");
  assert.equal(lazyBreakdown.availabilityDiagnostics.services?.find(row => row.service === "skin-balance")?.visibleEvents, 1);
  visibleBreakdown = { nb_events: 1, subtable: [visibleName] };

  segmentAvailable = false;
  const partialAnalytics = await getDashboardAnalytics();
  assert.equal(partialAnalytics.reportingStatus, "partial");
  assert.equal(partialAnalytics.bookingEventsAvailable, false);
  assert.match(partialAnalytics.reportingMessage ?? "", /úplné počty návštěv/);
  assert.equal(partialAnalytics.bookingActivity.term, 3);
  assert.equal(partialAnalytics.conversions, 3);

  segmentAvailable = true;
  pageUrlsAvailable = false;
  const withoutPageviews = await getDashboardAnalytics();
  assert.equal(withoutPageviews.reportingStatus, "partial");
  assert.equal(withoutPageviews.bookingPageviewsAvailable, false);
  assert.match(withoutPageviews.reportingMessage ?? "", /počet zobrazení stránky rezervace/);
  assert.deepEqual(withoutPageviews.bookingActivity, analytics.bookingActivity);

  pageUrlsAvailable = true;
  goalAvailable = false;
  const withoutGoal = await getDashboardAnalytics();
  assert.equal(withoutGoal.reportingStatus, "partial");
  assert.equal(withoutGoal.bookingGoalAvailable, false);
  assert.equal(withoutGoal.conversions, 0);
  assert.equal(withoutGoal.conversionRate, null);
  assert.match(withoutGoal.reportingMessage ?? "", /počet konverzí rezervačního cíle ani konverzní míru/);
  assert.equal(withoutGoal.bookingPageviews, analytics.bookingPageviews);
  assert.deepEqual(withoutGoal.bookingActivity, analytics.bookingActivity);
  assert.deepEqual(withoutGoal.sources, analytics.sources);
});

test("všechny reporty dashboardu včetně dalších stránek používají datum z doby zahájení", async (context) => {
  const { getDashboardAnalytics } = await import("./matomo");
  context.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-16T22:59:59.999Z") });
  const requests: URL[] = [];
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    requests.push(url);
    const action = url.searchParams.get("method");
    if (action === "VisitsSummary.get") {
      context.mock.timers.tick(1);
      return Response.json({ nb_visits: 1 });
    }
    if (action === "Goals.get") return Response.json({ nb_conversions: 1, conversion_rate: "100%", revenue: 100 });
    if (action === "Live.getLastVisitsDetails") {
      return Response.json([{
        idVisit: 1, lastActionTimestamp: Date.parse("2026-01-16T12:00:00Z") / 1_000,
        actionDetails: [{ type: "event", eventCategory: "Rezervace", eventAction: "Diagnostika výběru termínu aktivní" }],
      }]);
    }
    if (action === "Events.getAction") {
      return Response.json([{
        label: "Počet nabídnutých časů", idsubdatatable: 1, nb_events: 101,
        subtable: Array.from({ length: 100 }, (_, index) => ({ label: `sluzba-${index} | 2026-01-16 | 60min`, nb_events: 1 })),
      }]);
    }
    if (action === "Events.getNameFromActionId") {
      return Response.json([{ label: "sluzba-100 | 2026-01-16 | 60min", nb_events: 1 }]);
    }
    return Response.json([]);
  }) as typeof fetch;

  const report = await getDashboardAnalytics();
  assert.equal(report.availabilityDiagnostics.coverageStatus, "active");
  assert.equal(report.availabilityDiagnostics.services?.length, 101);
  assert.equal(getTodayInPrague(), "2026-01-17");
  assert.deepEqual(new Set(requests.map((url) => url.searchParams.get("date"))), new Set(["2026-01-16"]));
  for (const url of requests) getEventSegment(url);
  assert.deepEqual(new Set(requests.map((url) => url.searchParams.get("method"))), new Set([
    "VisitsSummary.get", "Goals.get", "Actions.getPageUrls", "Referrers.getReferrerType", "Referrers.getCampaigns",
    "Referrers.getSearchEngines", "Referrers.getSocials", "Live.getLastVisitsDetails", "Events.getAction", "Events.getNameFromActionId",
  ]));
});

test("getDashboardAnalytics rozlišuje zdroje a ověřuje jejich konverze přes Matomo", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    const method = url.searchParams.get("method");
    const withGoal = method?.startsWith("Referrers.") || method === "Goals.get";

    if (withGoal) {
      assert.equal(url.searchParams.get("idGoal"), "1");
    }

    if (method === "VisitsSummary.get" && getEventSegment(url) !== null) {
      return Response.json({ value: 0 });
    }

    const data: Record<string, unknown> = {
      "VisitsSummary.get": { nb_visits: 14 },
      "Goals.get": { nb_conversions: 4, conversion_rate: "28,57\u00a0%", revenue: 0 },
      "Actions.getPageUrls": [],
      "Referrers.getReferrerType": [
        { label: "Campaigns", nb_visits: 8, nb_conversions: 2 },
        { label: "Search Engines", nb_visits: 4, nb_conversions: 1 },
        { label: "Social Networks", nb_visits: 2, nb_conversions: 1 },
      ],
      "Referrers.getCampaigns": [
        { label: "sklik_search_ppstudio_v4_data", nb_visits: 5, nb_conversions: 2 },
        { label: "ppstudio_kosmetika_2026_10", nb_visits: 3, nb_conversions: 0 },
      ],
      "Referrers.getSearchEngines": [
        { label: "Google", nb_visits: 3, nb_conversions: 1 },
        { label: "Seznam", nb_visits: 1, nb_conversions: 0 },
      ],
      "Referrers.getSocials": [
        { label: "Facebook", nb_visits: 2, nb_conversions: 1 },
      ],
    };
    if (method === "Referrers.getSearchEngines" || method === "Referrers.getSocials") {
      assert.equal(url.searchParams.get("filter_limit"), "100");
    }
    return new Response(JSON.stringify(data[method ?? ""] ?? []), { status: 200 });
  }) as typeof fetch;

  const { getDashboardAnalytics } = await import("./matomo");
  const dashboard = await getDashboardAnalytics();

  assert.equal(dashboard.visits, 14);
  assert.equal(dashboard.conversionRate, 28.57);
  assert.deepEqual(dashboard.sources.find((row) => row.label === "Sklik"), {
    label: "Sklik",
    visits: 5,
    conversions: 2,
  });
  assert.deepEqual(dashboard.sources.find((row) => row.label === "Kampaně – neurčeno"), {
    label: "Kampaně – neurčeno",
    visits: 3,
    conversions: 0,
  });
  assert.deepEqual(dashboard.sources.find((row) => row.label === "Google (vyhledávač)"), {
    label: "Google (vyhledávač)",
    visits: 3,
    conversions: 1,
  });
  assert.deepEqual(dashboard.sources.find((row) => row.label === "Facebook (sociální síť)"), {
    label: "Facebook (sociální síť)",
    visits: 2,
    conversions: 1,
  });
  assert.equal(dashboard.sources.reduce((sum, row) => sum + row.visits, 0), 14);
  assert.equal(dashboard.sources.reduce((sum, row) => sum + row.conversions, 0), 4);
});

test("platné nuly zůstávají dostupné a výpadek detailu zachová souhrn referrerů", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    const method = url.searchParams.get("method");
    if (method === "VisitsSummary.get" && getEventSegment(url) !== null) return Response.json({ nb_visits: 0 });
    if (method === "VisitsSummary.get") return Response.json({ nb_visits: 0 });
    if (method === "Goals.get") return Response.json({ nb_conversions: 0, conversion_rate: 0, revenue: 0 });
    if (method === "Actions.getPageUrls") return Response.json([]);
    if (method === "Referrers.getReferrerType") return Response.json([{ label: "Campaigns", nb_visits: 7, nb_conversions: 0 }]);
    if (method === "Referrers.getCampaigns") return new Response("upstream failure", { status: 503 });
    return Response.json([]);
  }) as typeof fetch;

  const { getDashboardAnalytics } = await import("./matomo");
  const data = await getDashboardAnalytics();
  assert.equal(data.visitsAvailable, true);
  assert.equal(data.visits, 0);
  assert.equal(data.reportingStatus, "partial");
  assert.equal(data.sourceDetailsAvailable, false);
  assert.equal(data.sourcesAvailable, true);
  assert.deepEqual(data.sources, [{ label: "Kampaně – neurčeno", visits: 7, conversions: 0 }]);
  assert.equal(data.conversionRate, null);
});

test("neplatná a chybějící návštěvnost není zobrazena jako nula a health ověřuje payload", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    const method = url.searchParams.get("method");
    if (method === "VisitsSummary.get" && getEventSegment(url) !== null) return Response.json({ nb_visits: 0 });
    if (method === "VisitsSummary.get") return Response.json({ nb_visits: "not-a-number" });
    if (method === "Goals.get") return Response.json({ nb_conversions: 2, conversion_rate: 25, revenue: 0 });
    if (method === "Actions.getPageUrls") return Response.json([]);
    if (method === "Referrers.getReferrerType") return Response.json([]);
    return Response.json([]);
  }) as typeof fetch;
  const { getDashboardAnalytics, getMatomoReportingHealth } = await import("./matomo");
  const data = await getDashboardAnalytics();
  assert.equal(data.visitsAvailable, false);
  assert.equal(data.reportingStatus, "partial");
  assert.equal(data.visits, 0);
  assert.equal(data.conversionRate, null);
  assert.deepEqual(await getMatomoReportingHealth(), { status: "error", message: "Matomo reporting vrátil chybu. Zkontroluj konfiguraci nebo oprávnění API tokenu." });
});

test("Matomo request timeout aborts the request and reporting resolves with an error contract", async () => {
  let aborted = false;
  global.fetch = ((_: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve) => {
    init?.signal?.addEventListener("abort", () => { aborted = true; resolve(new Response("timeout", { status: 504 })); }, { once: true });
  })) as typeof fetch;
  const { getDashboardAnalytics } = await import("./matomo");
  const startedAt = Date.now();
  const data = await getDashboardAnalytics();
  assert.ok(Date.now() - startedAt < 4_000);
  assert.equal(aborted, true);
  assert.equal(data.reportingStatus, "error");
  assert.match(data.reportingMessage ?? "", /nedostupný|časový limit/);
});

test("pomalé hlavičky a tělo Live reportu sdílejí limit diagnostiky a zachovají ostatní reporty", async (context) => {
  const { getDashboardAnalytics } = await import("./matomo");
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date("2026-01-16T10:00:00Z") });
  let liveAborted = false;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    const method = url.searchParams.get("method");
    if (method === "VisitsSummary.get") {
      const segment = getEventSegment(url);
      if (segment === "eventCategory==Rezervace") {
        await new Promise((resolve) => setTimeout(resolve, 2_400));
        return Response.json({ nb_visits: 1 });
      }
      return Response.json({ nb_visits: 12 });
    }
    if (method === "Goals.get") return Response.json({ nb_conversions: 2, conversion_rate: "16.67%", revenue: 400 });
    if (method === "Live.getLastVisitsDetails") {
      init?.signal?.addEventListener("abort", () => { liveAborted = true; }, { once: true });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const response = Response.json([]);
      response.json = () => new Promise(() => {});
      return response;
    }
    return Response.json([]);
  }) as typeof fetch;

  const report = getDashboardAnalytics();
  context.mock.timers.tick(2_400);
  await new Promise<void>((resolve) => setImmediate(resolve));
  context.mock.timers.tick(1_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  context.mock.timers.tick(1_099);
  assert.equal(liveAborted, false);
  context.mock.timers.tick(1);
  assert.equal(liveAborted, true);

  const data = await report;
  assert.equal(data.reportingStatus, "partial");
  assert.equal(data.availabilityDiagnostics.coverageStatus, "partial");
  assert.equal(data.visits, 12);
  assert.equal(data.conversions, 2);
});

test("hlavičky a tělo jedné odpovědi Matoma mají společný limit 2,5 s", async (context) => {
  const { getMatomoReportingHealth } = await import("./matomo");
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  let aborted = false;
  global.fetch = (async (_: RequestInfo | URL, init?: RequestInit) => {
    init?.signal?.addEventListener("abort", () => { aborted = true; }, { once: true });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const response = Response.json({ nb_visits: 1 });
    response.json = () => new Promise(() => {});
    return response;
  }) as typeof fetch;

  const health = getMatomoReportingHealth();
  context.mock.timers.tick(2_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  context.mock.timers.tick(499);
  assert.equal(aborted, false);
  context.mock.timers.tick(1);
  assert.equal(aborted, true);
  assert.equal((await health).status, "error");
});

test("health Matoma označí HTTP autentizační chybu jako blocked", async () => {
  global.fetch = (async () => new Response("unauthorized", { status: 401 })) as typeof fetch;
  const { getMatomoReportingHealth } = await import("./matomo");
  assert.deepEqual(await getMatomoReportingHealth(), {
    status: "blocked",
    message: "Matomo reporting je dočasně zablokovaný. Zkontroluj API token nebo lockout v Matomu.",
  });
});

test("chybné JSON a nevalidní referrery jsou nedostupné a nevyrobí pořadí zdrojů", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    const method = url.searchParams.get("method");
    if (method === "VisitsSummary.get" && getEventSegment(url) !== null) return Response.json({ value: 0 });
    if (method === "VisitsSummary.get") return new Response("{broken", { status: 200 });
    if (method === "Goals.get") return Response.json({ nb_conversions: 0, conversion_rate: 0, revenue: 0 });
    if (method === "Actions.getPageUrls") return Response.json([]);
    if (method === "Referrers.getReferrerType") return Response.json([{ label: "Search Engines", nb_visits: "NaN", nb_conversions: 0 }]);
    return Response.json([]);
  }) as typeof fetch;
  const { getDashboardAnalytics } = await import("./matomo");
  const data = await getDashboardAnalytics();
  assert.equal(data.reportingStatus, "partial");
  assert.equal(data.visitsAvailable, false);
  assert.equal(data.sourcesAvailable, false);
  assert.equal(data.topSource, "");
  assert.deepEqual(data.sources, []);
});

test("výpadek souhrnného reportu zdrojů zachová nezávislé návštěvy a konverze", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    const method = url.searchParams.get("method");
    if (method === "VisitsSummary.get" && getEventSegment(url) !== null) return Response.json({ nb_visits: 0 });
    if (method === "VisitsSummary.get") return Response.json({ nb_visits: 9 });
    if (method === "Goals.get") return Response.json({ nb_conversions: 2, conversion_rate: 22.22, revenue: 0 });
    if (method === "Actions.getPageUrls") return Response.json([]);
    if (method === "Referrers.getReferrerType") return new Response("upstream failure", { status: 503 });
    return Response.json([]);
  }) as typeof fetch;
  const { getDashboardAnalytics } = await import("./matomo");
  const data = await getDashboardAnalytics();
  assert.equal(data.reportingStatus, "partial");
  assert.equal(data.visitsAvailable, true);
  assert.equal(data.visits, 9);
  assert.equal(data.conversions, 2);
  assert.equal(data.conversionRate, 22.22);
  assert.equal(data.sourcesAvailable, false);
  assert.equal(data.topSource, "");
  assert.deepEqual(data.sources, []);
});

test("chybný formát chyby marketingového reportu zachová ostatní souhrny", async () => {
  const { getDashboardAnalytics } = await import("./matomo");
  for (const failLive of [false, true]) {
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(input.toString());
      const method = url.searchParams.get("method");
      if (!url.searchParams.has("segment")) {
        if (failLive && method === "VisitsSummary.get") return Response.json({ nb_visits: 10 });
        return Response.json({ result: "error", message: { code: "synthetic-error" } });
      }
      if (method === "VisitsSummary.get") return Response.json({ nb_visits: getEventSegment(url) === null ? 9 : 0 });
      if (method === "Goals.get") return Response.json({ nb_conversions: 2, conversion_rate: 22.22, revenue: 0 });
      return Response.json([]);
    }) as typeof fetch;

    const data = await getDashboardAnalytics();
    assert.equal(data.visits, 9);
    assert.equal(data.conversions, 2);
    assert.equal(data.conversionRate, 22.22);
    assert.deepEqual(data.marketingDiagnostics, { rawVisits: failLive ? 10 : null, excludedVisits: null, details: null });
  }
});

test("diagnostika používá stránkované Live návštěvy, deduplikuje průniky a kontroluje úplnost", async () => {
  const { fetchAvailabilityVisitCounts } = await import("./matomo");
  const offsets: string[] = [];
  const action = (eventAction: string) => ({ type: "event", eventCategory: "Rezervace", eventAction });
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    assert.equal(url.searchParams.has("token_auth"), false);
    assert.equal(init?.method, "POST");
    assert.equal(new URLSearchParams(String(init?.body)).get("token_auth"), "synthetic-test-token");
    const method = url.searchParams.get("method");
    if (method === "VisitsSummary.get") {
      assert.equal(url.searchParams.get("columns"), "nb_visits");
      assert.equal(getEventSegment(url), "eventCategory==Rezervace");
      return Response.json({ nb_visits: 201 });
    }
    assert.equal(method, "Live.getLastVisitsDetails");
    const offset = url.searchParams.get("filter_offset") ?? "";
    offsets.push(offset);
    assert.equal(url.searchParams.get("filter_limit"), "200");
    assert.equal(url.searchParams.get("showColumns"), "idVisit,lastActionTimestamp,actionDetails");
    assert.equal(url.searchParams.get("date"), getTodayInPrague());
    assert.equal(url.searchParams.get("doNotFetchActions"), "0");
    assert.equal(url.searchParams.get("flat"), "0");
    const pageStart = Number(offset);
    return Response.json(Array.from({ length: pageStart === 0 ? 200 : 1 }, (_, index) => {
      const visitNumber = pageStart + index + 1;
      const actions = [action("Diagnostika výběru termínu aktivní")];
      if (visitNumber === 1) actions.push(action("Datum vybráno"));
      if (visitNumber === 2) actions.push(action("Datum vybráno"), action("Nabídka časů zobrazena"), action("Čas vybrán"));
      return { idVisit: visitNumber, lastActionTimestamp: getTodayVisitTimestamp(), actionDetails: actions };
    }));
  }) as typeof fetch;

  const result = await fetchAvailabilityVisitCounts();
  assert.deepEqual(offsets, ["0", "200"]);
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.dateSelected, 2);
  assert.equal(result.availabilityOffered, 0);
  assert.equal(result.availabilityVisible, 1);
  assert.equal(result.timeSelected, 1);
  assert.equal(result.dateAndTime, 1);
  assert.equal(result.visibleAndTime, 1);

  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    if (url.searchParams.get("method") === "VisitsSummary.get") return Response.json({ nb_visits: 2 });
    return Response.json([
      { idVisit: 1, lastActionTimestamp: getTodayVisitTimestamp(), actionDetails: [action("Diagnostika výběru termínu aktivní")] },
      { idVisit: 1, lastActionTimestamp: getTodayVisitTimestamp() + 60, actionDetails: [action("Diagnostika výběru termínu aktivní")] },
    ]);
  }) as typeof fetch;
  assert.equal((await fetchAvailabilityVisitCounts()).coverageStatus, "partial");

  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    if (url.searchParams.get("method") === "VisitsSummary.get") return Response.json({ nb_visits: 0 });
    assert.fail("Historické neměřené období nemá volat Live API");
  }) as typeof fetch;
  assert.equal((await fetchAvailabilityVisitCounts()).coverageStatus, "not_measured");
});

test("diagnostika označí příliš velký nebo nedostupný Live soubor jako neúplný", async () => {
  const { fetchAvailabilityVisitCounts } = await import("./matomo");
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    return url.searchParams.get("method") === "VisitsSummary.get"
      ? Response.json({ nb_visits: 401 })
      : Response.json([]);
  }) as typeof fetch;
  assert.equal((await fetchAvailabilityVisitCounts()).coverageStatus, "partial");

  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
    return url.searchParams.get("method") === "VisitsSummary.get"
      ? Response.json({ nb_visits: 1 })
      : new Response("upstream failure", { status: 503 });
  }) as typeof fetch;
  assert.equal((await fetchAvailabilityVisitCounts()).coverageStatus, "partial");
});

test("diagnostika z Live API vybírá pražský den podle poslední akce v zimě i v létě", async () => {
  const { fetchAvailabilityVisitCounts } = await import("./matomo");
  const action = (eventAction: string) => ({ type: "event", eventCategory: "Rezervace", eventAction });
  const marker = action("Diagnostika výběru termínu aktivní");
  for (const [today, previousDay, utcHour] of [
    ["2026-01-16", "2026-01-15", "23"],
    ["2026-07-16", "2026-07-15", "22"],
  ]) {
    const timestamp = (iso: string) => Date.parse(iso) / 1_000;
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(input.toString());
      if (!url.searchParams.has("segment")) { assert.equal(url.searchParams.get("method"), "VisitsSummary.get"); return Response.json(null); }
      assert.equal(url.searchParams.get("date"), today);
      if (url.searchParams.get("method") === "VisitsSummary.get") return Response.json({ nb_visits: 2 });
      return Response.json([
        {
          idVisit: 1,
          lastActionTimestamp: String(timestamp(`${previousDay}T${utcHour}:00:00Z`)),
          actionDetails: [marker, action("Datum vybráno"), action("Čas vybrán")],
        },
        {
          idVisit: 2,
          lastActionTimestamp: timestamp(`${previousDay}T${utcHour}:00:00Z`) - 1,
          actionDetails: [action("Datum vybráno"), action("Nabídka časů zobrazena")],
        },
        {
          idVisit: 3,
          lastActionTimestamp: timestamp(`${today}T10:00:00Z`),
          actionDetails: [marker, action("Datum vybráno")],
        },
      ]);
    }) as typeof fetch;

    const result = await fetchAvailabilityVisitCounts(today);
    assert.equal(result.coverageStatus, "active");
    assert.equal(result.dateSelected, 2);
    assert.equal(result.availabilityVisible, 0);
    assert.equal(result.timeSelected, 1);
    assert.equal(result.dateAndTime, 1);
  }
});


test("marketing diagnostics retain raw campaigns, flag placeholders and correlate same-service ordered CTAs", async (t) => {
  const { fetchMarketingDiagnostics } = await import("./matomo");
  const findServices = t.mock.fn(async () => [{ slug: "skin-balance" }]);
  const date = getTodayInPrague();
  const stamp = getTodayVisitTimestamp();
  const event = (eventCategory: string, eventAction: string, eventName: string) => ({ type: "event", eventCategory, eventAction, eventName });
  const click = event("CTA", "Rezervace klik", "service_detail | hero | skin-balance");
  const detail = event("CTA", "Detail služby klik", "sluzby | karta | skin-balance");
  const header = event("CTA", "Rezervace klik", "sluzby | hlavička mobilní");
  const time = event("Rezervace", "Čas vybrán", "2027-01-06 | 16:00–17:00 | skin-balance | 60min");
  const success = event("Rezervace", "Vytvořena", "skin-balance");
  const fixture = [
    { idVisit: 1, lastActionTimestamp: stamp, provider: "Facebook, Inc.", operatingSystemCode: "LIN", referrerType: "campaign", referrerName: "ppstudio_meta_skin_balance", actionDetails: [
      { type: "action", url: "https://ppstudio.cz/rezervace?mtm_source=%7B%7Bsite_source_name%7D%7D&mtm_content=%7B%7Bplacement" }, click, time, success,
    ] },
    { idVisit: 2, lastActionTimestamp: stamp, provider: "Facebook, Inc.", operatingSystemCode: "IOS", referrerType: "campaign", referrerName: "ppstudio_meta_skin_balance", actionDetails: [
      { type: "action", url: "https://ppstudio.cz/sluzby/skin-balance?mtm_source=ig" }, detail, click, click, header,
      event("CTA", "Rezervace klik", "Synthetic Person | hero"),
      event("CTA", "Rezervace klik", "service_detail | Synthetic Person | skin-balance"),
      event("CTA", "Rezervace klik", "service_detail | hero | synthetic-person"),
      event("CTA", "Detail služby klik", "sluzby | karta | synthetic-person"),
      event("CTA", "Detail služby klik", "sluzby | hero | skin-balance"),
      time, success,
    ] },
    { idVisit: 3, lastActionTimestamp: stamp, provider: "Vodafone", operatingSystemCode: "IOS", referrerType: "campaign", referrerName: "ppstudio_meta_skin_balance", actionDetails: [
      { type: "action", url: "https://ppstudio.cz/rezervace?mtm_source=fb" }, success, click, event("Rezervace", "Čas vybrán", "2027-01-06 | 16:00–17:00 | skin-ritual | 60min"),
    ] },
  ];
  let rows = fixture;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input.toString());
    assert.equal(url.searchParams.has("segment"), false);
    assert.equal(url.searchParams.get("date"), date);
    assert.equal(init?.method, "POST");
    if (url.searchParams.get("method") === "VisitsSummary.get") return Response.json({ value: 3 });
    assert.equal(url.searchParams.get("method"), "Live.getLastVisitsDetails");
    return Response.json(rows);
  }) as typeof fetch;
  const report = (filteredVisits = 2) => fetchMarketingDiagnostics(date, Promise.resolve({ nb_visits: filteredVisits }), Date.now() + 4500, findServices);
  const result = await report();
  assert.equal(findServices.mock.callCount(), 1);
  assert.equal(result.rawVisits, 3);
  assert.equal(result.excludedVisits, 1);
  assert.deepEqual(result.details?.campaigns, [{ label: "ppstudio_meta_skin_balance", rawVisits: 3, filteredVisits: 2, unresolvedVisits: 1,
    total: { visits: 2, started: 0, timeSelected: 2, created: 2 }, direct: { visits: 1, started: 0, timeSelected: 1, created: 1 }, detail: { visits: 1, started: 0, timeSelected: 1, created: 1 }, other: { visits: 0, started: 0, timeSelected: 0, created: 0 } }]);
  assert.deepEqual(result.details?.tags.find(t => t.key === "mtm_source"), { key: "mtm_source", visits: 3, unresolved: 1 });
  assert.deepEqual(result.details?.ctas, [
    { label: "service_detail | hero | skin-balance", visits: 2, timeSelected: 1, created: 1 },
    { label: "sluzby | hlavička mobilní", visits: 1, timeSelected: 1, created: 1 },
  ]);
  assert.deepEqual(result.details?.detailClicks, [{ label: "sluzby | karta | skin-balance", visits: 1, reservationClicked: 1 }]);
  assert.equal(JSON.stringify(result).includes("https://"), false);
  assert.doesNotMatch(JSON.stringify(result), /synthetic[- ]person/i);
  findServices.mock.mockImplementation(async () => { throw new Error("Katalog nedostupný"); });
  const reportWithoutCatalog = await report();
  assert.deepEqual(reportWithoutCatalog.details?.campaigns, result.details?.campaigns);
  assert.deepEqual(reportWithoutCatalog.details?.ctas, [result.details?.ctas[1]]);
  assert.deepEqual(reportWithoutCatalog.details?.detailClicks, []);
  assert.equal((await report(3)).details, null);
  rows = fixture.slice(0, 2);
  assert.deepEqual(await report(), { rawVisits: 3, excludedVisits: null, details: null });
  rows = [fixture[0], fixture[0], fixture[2]];
  assert.deepEqual(await report(), { rawVisits: 3, excludedVisits: null, details: null });
});

test("marketing diagnostics suppress unapproved campaigns and retain all entry paths and validated website hosts", async () => {
  const { summarizeMarketingVisits } = await import("./marketing-diagnostics");
  const event = (eventAction: string, eventName: string) => ({ type: "event", eventCategory: "Rezervace", eventAction, eventName });
  const start = event("Rezervace zahájena", "Detail služby");
  const time = event("Čas vybrán", "2027-01-06 | 16:00–17:00 | skin-balance | 60min");
  const success = event("Vytvořena", "skin-balance");
  const visit = (referrerType: string, referrerName: string, path: string, actionDetails: Record<string, unknown>[] = []) => ({
    provider: "Vodafone", operatingSystemCode: "IOS", referrerType, referrerName,
    actionDetails: [{ type: "action", url: "https://ppstudio.cz" + path }, ...actionDetails],
  });
  const result = summarizeMarketingVisits([
    visit("campaign", "ppstudio_meta_skin_balance", "/sluzby", [start, time, success, success]),
    visit("campaign", "ppstudio_meta_skin_balance", "/rezervace", [start]),
    visit("campaign", "Synthetic_Person", "/"),
    visit("campaign", "Synthetic_Identifier", "/"),
    visit("website", "alpha.example", "/"),
    visit("website", "beta.example", "/", [start, time]),
    visit("website", "https://private.example/path", "/"),
    visit("website", "192.0.2.1", "/"),
  ], 8, new Set());
  assert.equal(result.excludedVisits, 0);
  assert.equal(JSON.stringify(result).includes("Synthetic_"), false);
  assert.equal(JSON.stringify(result).includes("private.example"), false);
  assert.equal(JSON.stringify(result).includes("192.0.2.1"), false);
  const known = result.details?.campaigns.find(c => c.label === "ppstudio_meta_skin_balance");
  assert.deepEqual(known?.total, { visits: 2, started: 2, timeSelected: 1, created: 1 });
  assert.deepEqual(known?.other, { visits: 1, started: 1, timeSelected: 1, created: 1 });
  assert.equal(known?.direct.visits, 1);
  assert.equal(known?.detail.visits, 0);
  assert.equal(result.details?.campaigns.find(c => c.label === "Ostatní / skryto")?.rawVisits, 2);
  assert.equal(result.details?.sources.find(c => c.label === "website / alpha.example")?.rawVisits, 1);
  assert.deepEqual(result.details?.sources.find(c => c.label === "website / beta.example")?.total, { visits: 1, started: 1, timeSelected: 1, created: 0 });
  assert.equal(result.details?.sources.find(c => c.label === "website / Ostatní / skryto")?.rawVisits, 2);
});


test("historická marketingová analytika používá pouze agregace a shodný range a kohorty", async () => {
  const { collectMarketingPeriod } = await import("./matomo");
  const { getMarketingPeriodRange } = await import("./marketing-period");
  const range = getMarketingPeriodRange("2026-12-16", 30);
  const seen = new Set<string>();
  const metricCounts = new Map<string | null, number>([[null, 20], [trafficSegment, 18]]);
  for (const [action, visits] of [["Rezervace zahájena", 7], ["Čas vybrán", 5], ["Vytvořena", 2]] as const) {
    metricCounts.set(trafficSegment + ";eventCategory==Rezervace;eventAction==" + encodeURIComponent("Rezervace / " + action) + ",eventAction==" + encodeURIComponent(action), visits);
  }
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input.toString());
    const method = url.searchParams.get("method");
    const segment = url.searchParams.get("segment");
    assert.equal(url.searchParams.get("period"), "range");
    assert.equal(url.searchParams.get("date"), "2026-11-16,2026-12-15");
    assert.equal(url.searchParams.get("filter_limit"), "-1");
    assert.equal(url.searchParams.get("flat"), "0");
    assert.equal(url.searchParams.has("token_auth"), false);
    assert.equal(new URLSearchParams(String(init?.body)).get("token_auth"), "synthetic-test-token");
    assert.equal(init?.method, "POST");
    assert.ok(metricCounts.has(segment));
    const key = method + ":" + segment;
    assert.equal(seen.has(key), false);
    seen.add(key);
    const visits = metricCounts.get(segment)!;
    switch (method) {
      case "VisitsSummary.get":
        assert.equal(url.searchParams.get("columns"), "nb_visits");
        return Response.json({ value: visits });
      case "Referrers.getReferrerType":
        return Response.json([{ segment: "referrerType==campaign", label: "Kampaně", nb_visits: visits }]);
      case "Referrers.getCampaigns":
        return Response.json([{ label: "ppstudio_meta_skin_balance", nb_visits: visits }]);
      case "Referrers.getSearchEngines":
      case "Referrers.getSocials":
      case "Referrers.getWebsites":
        return Response.json([]);
      default: assert.fail("Neočekávaná metoda: " + method);
    }
  }) as typeof fetch;
  const report = await collectMarketingPeriod(range);
  assert.equal(report.status, "ok");
  assert.equal(seen.size, 30);
  assert.deepEqual(report.campaigns, [{ label: "ppstudio_meta_skin_balance", rawVisits: 20, filteredVisits: 18, started: 7, timeSelected: 5, created: 2 }]);
});


test("historický report po neplatném souhrnu neodesílá žádný rozpad", async () => {
  const { collectMarketingPeriod } = await import("./matomo");
  const { getMarketingPeriodRange } = await import("./marketing-period");
  const range = getMarketingPeriodRange("2026-12-16", 7);
  for (const invalid of ["http503", "invalid", "inconsistent"] as const) {
    const methods: string[] = [];
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(input.toString());
      methods.push(url.searchParams.get("method") ?? "");
      const segment = url.searchParams.get("segment");
      if (segment === trafficSegment) {
        if (invalid === "http503") return new Response(null, { status: 503 });
        if (invalid === "invalid") return Response.json({ value: "invalid" });
        return Response.json({ value: 21 });
      }
      return Response.json({ value: segment === null ? 20 : 2 });
    }) as typeof fetch;
    assert.deepEqual(await collectMarketingPeriod(range), { ...range, status: "error", totals: null, campaigns: null, sources: null });
    assert.deepEqual(methods, Array(5).fill("VisitsSummary.get"));
  }
});
