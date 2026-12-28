import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";

import {
  buildSafeMatomoPath,
  buildSafeMatomoReferrer,
  claimMatomoPageview,
  ensureMatomoTrackingPath,
  initializeVoucherTracking,
  trackPublicVoucherResult,
  trackBookingVoucherVerification,
  trackBookingEvent,
  trackMatomoEvent,
  shouldInitializeMatomo,
  shouldInitializeMatomoTracking,
  shouldTrackMatomoPath,
} from "./matomo";

const originalEnv = {
  enabled: process.env.NEXT_PUBLIC_MATOMO_ENABLED,
  url: process.env.NEXT_PUBLIC_MATOMO_URL,
  siteId: process.env.NEXT_PUBLIC_MATOMO_SITE_ID,
};

const originalWindow = globalThis.window;
const globalWindow = globalThis as typeof globalThis & { window?: Window & typeof globalThis };

function setMatomoConfigured() {
  process.env.NEXT_PUBLIC_MATOMO_ENABLED = "true";
  process.env.NEXT_PUBLIC_MATOMO_URL = "https://matomo.example.com/";
  process.env.NEXT_PUBLIC_MATOMO_SITE_ID = "1";
}

function restoreEnv() {
  if (originalEnv.enabled === undefined) {
    delete process.env.NEXT_PUBLIC_MATOMO_ENABLED;
  } else {
    process.env.NEXT_PUBLIC_MATOMO_ENABLED = originalEnv.enabled;
  }

  if (originalEnv.url === undefined) {
    delete process.env.NEXT_PUBLIC_MATOMO_URL;
  } else {
    process.env.NEXT_PUBLIC_MATOMO_URL = originalEnv.url;
  }

  if (originalEnv.siteId === undefined) {
    delete process.env.NEXT_PUBLIC_MATOMO_SITE_ID;
  } else {
    process.env.NEXT_PUBLIC_MATOMO_SITE_ID = originalEnv.siteId;
  }
}

function restoreWindow() {
  if (originalWindow === undefined) {
    Reflect.deleteProperty(globalWindow, "window");
    return;
  }

  globalWindow.window = originalWindow;
}

function setMockWindow(windowMock: Partial<Window>) {
  globalWindow.window = windowMock as Window & typeof globalThis;
}

test("shouldInitializeMatomoTracking disables initialization when disabled flag is true", () => {
  setMatomoConfigured();

  assert.equal(shouldInitializeMatomo("/"), true);
  assert.equal(shouldInitializeMatomoTracking("/", { disabled: false }), true);
  assert.equal(shouldInitializeMatomoTracking("/", { disabled: true }), false);
});

test("shouldInitializeMatomoTracking keeps existing admin route protection", () => {
  setMatomoConfigured();

  assert.equal(shouldInitializeMatomoTracking("/admin"), false);
  assert.equal(shouldInitializeMatomoTracking("/admin", { disabled: false }), false);
  assert.equal(shouldTrackMatomoPath("/admin"), false);
});

test("analytika se nenačte na citlivých voucherových URL ani při SPA navigaci", () => {
  setMatomoConfigured();
  const voucherParams = new URLSearchParams("voucher=SYNTHETIC-VOUCHER");
  const verificationParams = new URLSearchParams("code=SYNTHETIC-VOUCHER");

  assert.equal(shouldInitializeMatomoTracking("/rezervace", {}, voucherParams), false);
  assert.equal(shouldInitializeMatomoTracking("/vouchery/overeni", {}, verificationParams), false);
  assert.equal(shouldInitializeMatomoTracking("/rezervace", {}, new URLSearchParams("source=voucher")), true);
});

test("claimMatomoPageview deduplicates one navigation but tracks a return from an untracked route", () => {
  setMockWindow({});

  assert.equal(claimMatomoPageview("/", true), true);
  assert.equal(claimMatomoPageview("/", true), false);
  assert.equal(claimMatomoPageview("/rezervace/storno/[token]", false), false);
  assert.equal(claimMatomoPageview("/", true), true);
});

test("claimMatomoPageview keeps a return trackable after consecutive untracked routes", () => {
  setMockWindow({});

  assert.equal(claimMatomoPageview("/rezervace", true), true);
  assert.equal(claimMatomoPageview("/rezervace/sprava/[token]", false), false);
  assert.equal(claimMatomoPageview("/rezervace/storno/[token]", false), false);
  assert.equal(claimMatomoPageview("/rezervace", true), true);
  assert.equal(claimMatomoPageview("/sluzby", true), true);
});

after(() => {
  restoreEnv();
  restoreWindow();
});

afterEach(() => {
  restoreWindow();
});

test("buildSafeMatomoPath removes sensitive query params and rewrites token routes", () => {
  assert.equal(
    buildSafeMatomoPath("/rezervace/storno/abc123"),
    "/rezervace/storno/[token]",
  );

  const searchParams = new URLSearchParams({
    service: "lash-lifting",
    email: "jana@example.com",
    phone: "+420 777 123 456",
    redirect: "/rezervace/sprava/secret-token",
  });

  assert.equal(
    buildSafeMatomoPath("/rezervace", searchParams),
    "/rezervace?service=lash-lifting",
  );
});

test("analytická URL odstraní kód poukazu při ověření i při přechodu do rezervace", () => {
  const params = new URLSearchParams("code=PP-2026-ABCDEF&utm_source=mailing");
  assert.equal(buildSafeMatomoPath("/vouchery/overeni", params), "/vouchery/overeni");
  assert.equal(buildSafeMatomoPath("/vouchery/overeni/", params), "/vouchery/overeni");

  const bookingParams = new URLSearchParams("voucher=PP-2026-ABCDEF&source=voucher&service=pece");
  assert.equal(buildSafeMatomoPath("/rezervace", bookingParams), "/rezervace?source=voucher&service=pece");
  assert.equal(bookingParams.get("voucher"), "PP-2026-ABCDEF");
});

test("Matomo posílá pouze statické údaje a jednou měří otevření a výsledek ověření", async (t) => {
  setMatomoConfigured();
  const code = "PP-2026-ABCDEF";
  const url = new URL(`https://ppstudio.cz/vouchery/overeni?code=${code}&utm_source=${code}&urlref=${code}#${code}`);
  setMockWindow({
    location: url as unknown as Location,
    document: { referrer: url.href, title: code, cookie: "_pk_id.1.abc=0123456789abcdef.1700000000" } as Document,
    sessionStorage: { getItem: () => null, setItem: () => undefined } as unknown as Storage,
  });
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    requests.push(new Request(input, init));
    return new Response();
  });

  initializeVoucherTracking(url.pathname, url.searchParams, true);
  trackPublicVoucherResult(true);
  assert.equal(requests.length, 0);
  initializeVoucherTracking(url.pathname, url.searchParams, false);
  initializeVoucherTracking(url.pathname, url.searchParams, false);
  trackPublicVoucherResult(true);
  trackPublicVoucherResult(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(requests.length, 4);
  assert.equal(window._paq, undefined);
  for (const request of requests) {
    assert.equal(request.url, "https://matomo.example.com/matomo.php");
    assert.equal(request.referrerPolicy, "no-referrer");
    assert.equal(request.credentials, "omit");
    assert.equal(request.redirect, "follow");
  }
  const base = { idsite: "1", rec: "1", url: "https://ppstudio.cz/vouchery/overeni" };
  const event = { ...base, ca: "1", e_c: "Voucher" };
  const bodies = await Promise.all(requests.map(async (request) => Object.fromEntries(await request.formData())));
  assert.deepEqual(bodies, [
    { ...base, _id: "0123456789abcdef", action_name: "Ověření dárkového poukazu" },
    { ...event, _id: "0123456789abcdef", e_a: "Otevření přes QR" },
    { ...event, _id: "0123456789abcdef", e_a: "Ověření zahájeno", e_n: "Veřejná stránka" },
    { ...event, _id: "0123456789abcdef", e_a: "Ověření úspěšné", e_n: "Veřejná stránka" },
  ]);
});

test("Ruční ověření stejného GET parametru code nevytvoří QR událost", async (t) => {
  setMatomoConfigured();
  setMockWindow({
    location: { origin: "https://ppstudio.cz" } as Location,
    document: { cookie: "" } as Document,
    sessionStorage: { getItem: () => null, setItem: () => undefined } as unknown as Storage,
  });
  const bodies: URLSearchParams[] = [];
  t.mock.method(globalThis, "fetch", async (_input: string, init: RequestInit) => {
    bodies.push(init.body as URLSearchParams);
    return new Response();
  });

  initializeVoucherTracking("/vouchery/overeni", new URLSearchParams("code=TEST-VOUCHER&tracking_source=manual"), false);
  trackPublicVoucherResult(false);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(bodies.map((body) => body.get("e_a")), ["Ověření zahájeno", "Ověření neúspěšné"]);
  assert.equal(bodies.every((body) => /^[a-f0-9]{16}$/.test(body.get("_id") ?? "")), true);
  assert.ok(bodies.every((body) => !body.toString().includes("TEST-VOUCHER")));
});

test("Voucher Tracking API respektuje existující Matomo opt-out cookie", async (t) => {
  setMatomoConfigured();
  setMockWindow({
    location: { origin: "https://ppstudio.cz" } as Location,
    document: { cookie: "mtm_consent_removed=1" } as Document,
  });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests += 1;
    return new Response();
  });

  initializeVoucherTracking("/vouchery/overeni", new URLSearchParams("code=TEST-VOUCHER"), false);
  trackPublicVoucherResult(true);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(requests, 0);
});

test("Prázdná stránka, neúspěšné ověření a předvyplněná rezervace mají odlišné události", async (t) => {
  setMatomoConfigured();
  setMockWindow({
    location: { origin: "https://ppstudio.cz" } as Location,
    document: { cookie: "" } as Document,
    sessionStorage: { getItem: () => null, setItem: () => undefined } as unknown as Storage,
  });
  const bodies: URLSearchParams[] = [];
  t.mock.method(globalThis, "fetch", async (_input: string, init: RequestInit) => {
    bodies.push(init.body as URLSearchParams);
    return new Response();
  });
  initializeVoucherTracking("/vouchery/overeni", new URLSearchParams(), false);
  initializeVoucherTracking("/", new URLSearchParams(), false);
  claimMatomoPageview("/", true);
  initializeVoucherTracking("/vouchery/overeni", new URLSearchParams("code=TEST-VOUCHER"), false);
  trackPublicVoucherResult(false);
  initializeVoucherTracking("/rezervace", new URLSearchParams("voucher=TEST-VOUCHER"), false);
  trackBookingVoucherVerification("Ověření zahájeno");
  trackBookingVoucherVerification("Ověření neúspěšné");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(bodies.length, 7);
  assert.deepEqual(bodies.map((body) => body.get("e_a")), [
    null, null, "Otevření přes QR", "Ověření zahájeno", "Ověření neúspěšné",
    "Ověření zahájeno", "Ověření neúspěšné",
  ]);
  assert.equal(bodies.at(-1)?.get("e_n"), "Rezervační formulář");
  assert.equal(bodies.at(-1)?.get("url"), "https://ppstudio.cz/rezervace");
  assert.ok(bodies.every((body) => !body.toString().includes("TEST-VOUCHER")));
});

test("analytická URL zachová atribuční parametry a vyřadí citlivé hodnoty podle původních pravidel", () => {
  const params = new URLSearchParams("service=lash-lifting&source=homepage&utm_source=facebook&email=jana%40example.com&note=private");
  assert.equal(buildSafeMatomoPath("/rezervace", params), "/rezervace?service=lash-lifting&source=homepage&utm_source=facebook");
});

test("Matomo referrer zachová jen původ HTTP(S)", () => {
  assert.equal(buildSafeMatomoReferrer("https://example.test/vouchery/overeni?code=SYNTHETIC#private"), "https://example.test/");
  assert.equal(buildSafeMatomoReferrer(""), "");
  assert.equal(buildSafeMatomoReferrer("file:///private"), "");
  assert.equal(buildSafeMatomoReferrer("invalid"), "");
});

test("trackMatomoEvent allows safe storno actions but still blocks raw token paths", () => {
  setMatomoConfigured();

  const calls: unknown[][] = [];
  setMockWindow({
    _paq: {
      push(payload: unknown[]) {
        calls.push(payload);
      },
    } as unknown as Array<unknown[]>,
  });

  trackMatomoEvent("Rezervace", "Storno dokončeno", "Lash lifting");
  trackMatomoEvent("Rezervace", "Storno odesláno", "/rezervace/storno/secret-token");

  assert.deepEqual(calls, [
    ["trackEvent", "Rezervace", "Storno dokončeno", "Lash lifting"],
  ]);
});

test("filtr části dne posílá do Matoma nulový počet i zdroj vybraného času", async () => {
  setMatomoConfigured();
  const calls: unknown[][] = [];
  setMockWindow({ _paq: calls });
  const { trackBookingDayPartEvent } = await import("@/features/booking/components/booking-flow/booking-analytics");

  trackBookingDayPartEvent("Část dne změněna", "morning", { count: 0 });
  trackBookingDayPartEvent("Bez výsledků", "morning");
  trackBookingDayPartEvent("Čas vybrán podle filtru", "afternoon", { context: "Kalendář" });
  trackBookingDayPartEvent("Dokončení rezervace podle filtru", "afternoon");

  assert.deepEqual(calls, [
    ["trackEvent", "Rezervace – část dne", "Část dne změněna", "Dopoledne", 0],
    ["trackEvent", "Rezervace – část dne", "Bez výsledků", "Dopoledne"],
    ["trackEvent", "Rezervace – část dne", "Čas vybrán podle filtru", "Odpoledne | Kalendář"],
    ["trackEvent", "Rezervace – část dne", "Dokončení rezervace podle filtru", "Odpoledne"],
  ]);
  assert.ok(calls.every(([, , action]) => !/vytvořena/i.test(String(action))));
});

test("trackBookingEvent uses the stable Czech taxonomy and service slug", () => {
  setMatomoConfigured();

  const calls: unknown[][] = [];
  setMockWindow({
    _paq: {
      push(payload: unknown[]) {
        calls.push(payload);
      },
    } as unknown as Array<unknown[]>,
  });

  trackBookingEvent("Vytvořena", "korejsky-lash-lifting");

  assert.deepEqual(calls, [
    ["trackEvent", "Rezervace", "Vytvořena", "korejsky-lash-lifting"],
  ]);
});

test("Matomo přijímá nové kontaktní milníky a pouze bezpečné názvy polí", () => {
  setMatomoConfigured();
  const calls: unknown[][] = [];
  setMockWindow({ _paq: calls });

  trackBookingEvent("Kontaktní krok dosažen", "lash-lifting");
  trackBookingEvent("Vyplňování kontaktu zahájeno", "lash-lifting");
  for (const field of ["jméno", "e-mail", "telefon", "komentář"]) {
    trackBookingEvent("Kontaktní pole zahájeno", field);
  }
  trackBookingEvent("Kontaktní údaje platné", "lash-lifting");
  trackBookingEvent("Kontaktní pole zahájeno", "test@example.test");

  assert.deepEqual(calls, [
    ["trackEvent", "Rezervace", "Kontaktní krok dosažen", "lash-lifting"],
    ["trackEvent", "Rezervace", "Vyplňování kontaktu zahájeno", "lash-lifting"],
    ...["jméno", "e-mail", "telefon", "komentář"].map((field) => ["trackEvent", "Rezervace", "Kontaktní pole zahájeno", field]),
    ["trackEvent", "Rezervace", "Kontaktní údaje platné", "lash-lifting"],
  ]);
});

test("trackBookingEvent keeps the booking date action and name for Matomo diagnostics", () => {
  setMatomoConfigured();

  const calls: unknown[][] = [];
  setMockWindow({
    _paq: {
      push(payload: unknown[]) {
        calls.push(payload);
      },
    } as unknown as Array<unknown[]>,
  });

  trackBookingEvent("Datum vybráno", "2026-09-03");

  assert.deepEqual(calls, [
    ["trackEvent", "Rezervace", "Datum vybráno", "2026-09-03"],
  ]);
});

test("trackBookingEvent předává počty nabídnutých a zobrazených časů", () => {
  setMatomoConfigured();
  const calls: unknown[][] = [];
  setMockWindow({ _paq: { push(payload: unknown[]) { calls.push(payload); } } as unknown as Array<unknown[]> });

  trackBookingEvent("Počet nabídnutých časů", "skin-balance | 2026-09-03", 3);
  trackBookingEvent("Nabídka časů zobrazena", "skin-balance | 2026-09-03", 0);

  assert.deepEqual(calls, [
    ["trackEvent", "Rezervace", "Počet nabídnutých časů", "skin-balance | 2026-09-03", 3],
    ["trackEvent", "Rezervace", "Nabídka časů zobrazena", "skin-balance | 2026-09-03", 0],
  ]);
});

test("trackBookingEvent keeps the Čas vybrán funnel action with the detailed slot name", () => {
  setMatomoConfigured();

  const calls: unknown[][] = [];
  setMockWindow({
    _paq: {
      push(payload: unknown[]) {
        calls.push(payload);
      },
    } as unknown as Array<unknown[]>,
  });

  trackBookingEvent("Čas vybrán", "2026-09-03 | 10:00–11:15 | korejsky-lash-lifting");

  assert.deepEqual(calls, [
    ["trackEvent", "Rezervace", "Čas vybrán", "2026-09-03 | 10:00–11:15 | korejsky-lash-lifting"],
  ]);
});

test("ensureMatomoTrackingPath bootstraps token route without pageview", () => {
  setMatomoConfigured();

  const calls: unknown[][] = [];
  setMockWindow({
    document: { referrer: "https://example.test/vouchery/overeni?code=SYNTHETIC" } as Document,
    _paq: {
      push(payload: unknown[]) {
        calls.push(payload);
      },
    } as unknown as Array<unknown[]>,
  });

  ensureMatomoTrackingPath("/rezervace/storno/[token]");
  ensureMatomoTrackingPath("/rezervace/storno/[token]");

  assert.deepEqual(calls, [
    ["setTrackerUrl", "https://matomo.example.com/matomo.php"],
    ["setSiteId", "1"],
    ["setReferrerUrl", "https://example.test/"],
    ["enableHeartBeatTimer", 15],
    ["enableLinkTracking"],
    ["setCustomUrl", "/rezervace/storno/[token]"],
  ]);
});


test("Matomo zachová pouze vymezené Meta ID a odpovídající makra v paid_social", () => {
  const valid = new URLSearchParams({
    mtm_medium: "paid_social", mtm_cid: "120000000000000001",
    mtm_adset: "120000000000000002", mtm_ad: "120000000000000003",
    mtm_source: "ig", phone: "120000000000000004", arbitrary: "120000000000000005",
  });
  const result = new URL(buildSafeMatomoPath("/rezervace", valid), "https://ppstudio.cz");
  assert.equal(result.searchParams.get("mtm_cid"), "120000000000000001");
  assert.equal(result.searchParams.get("mtm_adset"), "120000000000000002");
  assert.equal(result.searchParams.get("mtm_ad"), "120000000000000003");
  assert.equal(result.searchParams.has("phone"), false);
  assert.equal(result.searchParams.has("arbitrary"), false);
  const macros = new URLSearchParams("mtm_medium=paid_social&mtm_cid={{campaign.id}}&mtm_adset={{adset.id}}&mtm_ad={{ad.id}}");
  assert.equal(buildSafeMatomoPath("/", macros), "/?" + macros.toString());
  for (const value of ["777123456", "+420777123456", "Synthetic_Person", "120000000000000001@example.test", "{{ad.id}}", "1200000000000000010", "012000000000000001"]) {
    const params = new URLSearchParams({ mtm_medium: "paid_social", mtm_cid: value });
    assert.equal(buildSafeMatomoPath("/", params), "/?mtm_medium=paid_social");
  }
  assert.equal(buildSafeMatomoPath("/", new URLSearchParams("mtm_cid=120000000000000001")), "/");
  assert.equal(buildSafeMatomoPath("/", new URLSearchParams("mtm_medium=email&mtm_ad=120000000000000003")), "/?mtm_medium=email");
  assert.equal(buildSafeMatomoPath("/", new URLSearchParams("mtm_medium=paid_social&mtm_ad=120000000000000003&mtm_ad=120000000000000004")), "/?mtm_medium=paid_social");
  assert.equal(buildSafeMatomoPath("/", new URLSearchParams("mtm_medium=paid_social&mtm_medium=paid_social&mtm_ad=120000000000000003")), "/?mtm_medium=paid_social");
  assert.equal(buildSafeMatomoPath("/rezervace/sprava/synthetic-token", valid), "/rezervace/sprava/[token]");
  setMatomoConfigured();
  valid.set("voucher", "SYNTHETIC-VOUCHER");
  assert.equal(shouldInitializeMatomoTracking("/rezervace", {}, valid), false);
});
