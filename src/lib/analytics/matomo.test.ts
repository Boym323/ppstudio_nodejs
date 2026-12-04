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
process.env.MATOMO_URL ??= "https://matomo.example.com";
process.env.MATOMO_SITE_ID ??= "1";
process.env.MATOMO_AUTH_TOKEN ??= "token";

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

test("getDashboardAnalytics odděluje pageviewy a počítá události z návštěv, ne z počtu událostí", async () => {
  let segmentAvailable = true;
  let pageUrlsAvailable = true;
  let goalAvailable = true;
  global.fetch = (async (input: RequestInfo | URL) => {
    const rawUrl = typeof input === "string" ? input : input.toString();
    const url = new URL(rawUrl);
    const method = url.searchParams.get("method");

    if (method === "VisitsSummary.get") {
      const segment = url.searchParams.get("segment");
      if (segment) {
        assert.equal(url.searchParams.get("columns"), "nb_visits");
        if (segment === "eventCategory==Rezervace") return Response.json({ value: 6 });
        assert.match(segment, /^eventCategory==Rezervace;/);
        if (segment.includes("Datum%20vybr%C3%A1no")) return Response.json({ value: 2 });
        if (segment.includes("Nab%C3%ADdka%20%C4%8Das%C5%AF%20zobrazena")) return Response.json({ value: 1 });
        assert.match(segment, /eventAction==Slu%C5%BEba%20vybr%C3%A1na/);
        assert.match(segment, /,eventAction==Slu%C5%BEba%20p%C5%99edvypln%C4%9Bna/);
        return segmentAvailable
          ? Response.json({ value: 6 })
          : Response.json({ result: "error", message: "Segment unavailable" });
      }
      return new Response(
        JSON.stringify({
          nb_visits: 10,
        }),
        { status: 200 },
      );
    }

    if (method === "Live.getLastVisitsDetails") {
      assert.equal(url.searchParams.get("segment"), "eventCategory==Rezervace");
      assert.equal(url.searchParams.get("filter_offset"), "0");
      const action = (eventAction: string) => ({ type: "event", eventCategory: "Rezervace", eventAction });
      return Response.json([
        { idVisit: 1, actionDetails: [action("Diagnostika výběru termínu aktivní"), action("Datum vybráno"), action("Čas vybrán")] },
        { idVisit: 2, actionDetails: [action("Diagnostika výběru termínu aktivní"), action("Datum vybráno")] },
        { idVisit: 3, actionDetails: [action("Diagnostika výběru termínu aktivní"), action("Počet nabídnutých časů"), action("Nabídka časů zobrazena"), action("Čas vybrán")] },
        { idVisit: 4, actionDetails: [action("Diagnostika výběru termínu aktivní"), action("Nabídka časů zobrazena")] },
        { idVisit: 5, actionDetails: [action("Diagnostika výběru termínu aktivní")] },
        { idVisit: 6, actionDetails: [action("Diagnostika výběru termínu aktivní")] },
      ]);
    }

    if (method === "Events.getCategory") {
      assert.equal(url.searchParams.get("expanded"), "1");
      assert.equal(url.searchParams.get("secondaryDimension"), "eventAction");
      return Response.json([
        { label: "Správa rezervace", subtable: [{ label: "Čas vybrán", nb_visits: 8 }] },
        { label: "Rezervace", subtable: [
          { label: "Rezervace zahájena", nb_visits: 7, nb_events: 100 },
          { label: "Rezervace / Služba vybrána", nb_visits: 5, nb_events: 8 },
          { label: "Rezervace / Služba předvyplněna", nb_visits: 2, nb_events: 3 },
          { label: "Rezervace / Datum vybráno", nb_visits: 4, nb_events: 6 },
          { label: "Počet nabídnutých časů", nb_visits: 4, nb_events: 8 },
          { label: "Nabídka časů zobrazena", nb_visits: 3, nb_events: 5 },
          { label: "Čas vybrán", nb_visits: 3, nb_events: 5 },
          { label: "Rezervace / Odeslána rezervace", nb_visits: 2, nb_events: 3 },
          { label: "Rezervace / Vytvořena", nb_visits: 1, nb_events: 2 },
          { label: "Rezervace / Kontakt zahájen", nb_visits: 4, nb_events: 40 },
          { label: "Rezervace / Kontakt pole fokus", nb_visits: 3, nb_events: 30 },
          { label: "Rezervace / Kontaktní pole zahájeno", nb_visits: 2, nb_events: 20 },
          { label: "Rezervace / Kontakt pole chyba", nb_visits: 1, nb_events: 10 },
        ] },
      ]);
    }

    if (method === "Events.getAction") {
      const segment = url.searchParams.get("segment") ?? "";
      if (!url.searchParams.has("secondaryDimension")) {
        return Response.json([{ label: "Počet nabídnutých časů", avg_event_value: "2.5" }]);
      }
      if (segment.includes("eventAction==Po%C4%8Det%20nab%C3%ADdnut%C3%BDch%20%C4%8Das%C5%AF")) {
        return Response.json([{ label: "Počet nabídnutých časů", subtable: [{ label: "skin-balance | 2026-12-08", nb_events: 10 }] }]);
      }
      if (segment.includes("eventAction==Nab%C3%ADdka%20%C4%8Das%C5%AF%20zobrazena")) {
        return Response.json([{ label: "Nabídka časů zobrazena", subtable: [{ label: "skin-balance | 2026-12-08", nb_events: 4 }] }]);
      }
      if (segment.includes("eventAction==%C4%8Cas%20vybr%C3%A1n")) {
        return Response.json([{ label: "Čas vybrán", subtable: [{ label: "2026-12-08 | 10:00–11:00 | skin-balance", nb_events: 3 }] }]);
      }
      return Response.json([]);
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
  assert.deepEqual(analytics.availabilityDiagnostics, {
    available: true,
    coverageStatus: "active",
    dateSelected: 2,
    availabilityOffered: 1,
    availabilityVisible: 2,
    timeSelected: 2,
    dateWithoutTimeRate: 50,
    visibleWithoutTimeRate: 50,
    averageOfferedTimes: 2.5,
    services: [{ service: "skin-balance", offeredEvents: 10, visibleEvents: 4, selectedTimeEvents: 3 }],
  });
  assert.equal(analytics.conversionRate, 30);
  assert.deepEqual(analytics.sources, [
    { label: "Přímý vstup", visits: 10, conversions: 3 },
  ]);
  assert.deepEqual(analytics.contactStepQuality, {
    started: 4,
    fieldFocus: 3,
    fieldInputStarted: 2,
    fieldError: 1,
    focusRate: 75,
    inputRate: 50,
    errorRate: 25,
  });

  segmentAvailable = false;
  const partialAnalytics = await getDashboardAnalytics();
  assert.equal(partialAnalytics.reportingStatus, "partial");
  assert.equal(partialAnalytics.bookingActivity.service, 5);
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
  assert.equal(withoutGoal.conversionRate, 0);
  assert.match(withoutGoal.reportingMessage ?? "", /počet konverzí rezervačního cíle ani konverzní míru/);
  assert.equal(withoutGoal.bookingPageviews, analytics.bookingPageviews);
  assert.deepEqual(withoutGoal.bookingActivity, analytics.bookingActivity);
  assert.deepEqual(withoutGoal.sources, analytics.sources);
});

test("getDashboardAnalytics rozlišuje zdroje a ověřuje jejich konverze přes Matomo", async () => {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const method = url.searchParams.get("method");
    const withGoal = method?.startsWith("Referrers.") || method === "Goals.get";

    if (withGoal) {
      assert.equal(url.searchParams.get("idGoal"), "1");
    }

    const data: Record<string, unknown> = {
      "VisitsSummary.get": { nb_visits: 14 },
      "Goals.get": { nb_conversions: 4, conversion_rate: 28.57, revenue: 0 },
      "Actions.getPageUrls": [],
      "Events.getCategory": [],
      "Live.getLastVisitsDetails": [],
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
  assert.equal(dashboard.availabilityDiagnostics.available, false);
  assert.equal(dashboard.availabilityDiagnostics.dateSelected, null);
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

test("diagnostika vyžaduje aktivní marker a spojuje události po návštěvách přes Live API", async () => {
  const { fetchAvailabilityVisitCounts } = await import("./matomo");
  let events: Array<Record<string, unknown>> = [
    { idVisit: 41, actionDetails: [{ type: "event", eventCategory: "Rezervace", eventAction: "Datum vybráno" }] },
  ];
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (url.searchParams.get("method") === "VisitsSummary.get") return Response.json({ nb_visits: 1 });
    if (url.searchParams.get("method") === "Live.getLastVisitsDetails") return Response.json(events);
    return Response.json([]);
  }) as typeof fetch;

  const historical = await fetchAvailabilityVisitCounts();
  assert.equal(historical.coverageStatus, "not_measured");
  assert.equal(historical.dateSelected, null);

  events = [{ idVisit: 42, actionDetails: [
    { type: "event", eventCategory: "Rezervace", eventAction: "Diagnostika výběru termínu aktivní" },
    { type: "event", eventCategory: "Rezervace", eventAction: "Rezervace / Datum vybráno" },
    { type: "event", eventCategory: "Rezervace", eventAction: "Rezervace / Čas vybrán" },
  ] }];
  const measured = await fetchAvailabilityVisitCounts();
  assert.equal(measured.coverageStatus, "active");
  assert.equal(measured.dateSelected, 1);
  assert.equal(measured.dateAndTime, 1);

  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (url.searchParams.get("method") === "VisitsSummary.get") return Response.json({ nb_visits: 2 });
    return Response.json(events);
  }) as typeof fetch;
  assert.equal((await fetchAvailabilityVisitCounts()).coverageStatus, "partial");

  global.fetch = (async () => Response.json({ result: "error", message: "unavailable" })) as typeof fetch;
  assert.equal((await fetchAvailabilityVisitCounts()).coverageStatus, "unavailable");
});
