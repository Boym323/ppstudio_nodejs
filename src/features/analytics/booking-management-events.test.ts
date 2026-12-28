import assert from "node:assert/strict";
import test from "node:test";

import {
  buildBookingManagementTrackingBody,
  formatBookingManagementEventName,
  sendBookingManagementEvent,
} from "./booking-management-events";

test("termín se formátuje v Europe/Prague včetně zimního a letního času", () => {
  assert.equal(formatBookingManagementEventName(new Date("2026-12-22T09:30:00.000Z")), "22.12.2026 10:30");
  assert.equal(formatBookingManagementEventName(new Date("2026-07-21T08:00:00.000Z")), "21.07.2026 10:00");
});

test("Tracking API payload obsahuje jen statickou URL a bezpečné event pole", () => {
  const body = new URLSearchParams(buildBookingManagementTrackingBody({
    category: "Rezervace",
    action: "Storno dokončeno",
    name: "22.12.2026 10:30",
  }, "999"));

  assert.equal(body.get("idsite"), "999");
  assert.equal(body.get("ca"), "1");
  assert.equal(body.get("e_c"), "Rezervace");
  assert.equal(body.get("e_a"), "Storno dokončeno");
  assert.equal(body.get("e_n"), "22.12.2026 10:30");
  assert.equal(body.get("url"), "https://ppstudio.cz/_analytics/booking-management");
  assert.equal(body.has("idgoal"), false);
  assert.equal(body.has("urlref"), false);
  assert.equal(body.has("token_auth"), false);
});

test("Tracking API znovu použije pouze validní Matomo visitor ID", () => {
  const event = {
    category: "Rezervace" as const,
    action: "Storno dokončeno" as const,
    name: "22.12.2026 10:30",
  };
  const withVisitor = new URLSearchParams(buildBookingManagementTrackingBody(event, "999", "0123456789abcdef"));
  const invalidVisitor = new URLSearchParams(buildBookingManagementTrackingBody(event, "999", "private-token"));

  assert.equal(withVisitor.get("_id"), "0123456789abcdef");
  assert.equal(invalidVisitor.has("_id"), false);
  assert.equal(withVisitor.get("url"), "https://ppstudio.cz/_analytics/booking-management");
});

test("odeslání používá POST a nepropaguje chybu Matomo do operace", async () => {
  let request: { url: string; init?: RequestInit } | undefined;
  await sendBookingManagementEvent({
    category: "Správa rezervace",
    action: "Změna termínu dokončena",
    name: "21.12.2026 14:00",
  }, {
    enabled: true,
    matomoUrl: "https://matomo.example.test/",
    siteId: "999",
    fetchImpl: async (url, init) => {
      request = { url: String(url), init };
      throw new Error("synthetic transport failure");
    },
  });

  assert.equal(request?.url, "https://matomo.example.test/matomo.php");
  assert.equal(request?.init?.method, "POST");
  assert.equal(request?.init?.cache, "no-store");
  assert.equal(new URLSearchParams(String(request?.init?.body)).get("e_n"), "21.12.2026 14:00");
});

test("nepřijímá token ani jiné hodnoty mimo bezpečný eventName kontrakt", async () => {
  let calls = 0;
  await sendBookingManagementEvent({
    category: "Rezervace",
    action: "Storno otevřeno",
    name: "secret-action-token",
  }, {
    enabled: true,
    matomoUrl: "https://matomo.example.test",
    siteId: "999",
    fetchImpl: async () => {
      calls += 1;
      return new Response(null, { status: 204 });
    },
  });

  assert.equal(calls, 0);
});

test("timeout Matomo požadavku skončí bez chyby a bez retry", async () => {
  let calls = 0;
  await sendBookingManagementEvent({
    category: "Rezervace",
    action: "Storno odesláno",
    name: "22.12.2026 10:30",
  }, {
    enabled: true,
    matomoUrl: "https://matomo.example.test",
    siteId: "999",
    fetchImpl: (_url, init) => new Promise<Response>((_resolve, reject) => {
      calls += 1;
      init?.signal?.addEventListener("abort", () => reject(new Error("synthetic timeout")), { once: true });
    }),
  });

  assert.equal(calls, 1);
});

test("diagnostika rozlišuje transport a omezuje opakované bezpečné záznamy", async (t) => {
  let now = Date.now() + 1_000_000;
  t.mock.method(Date, "now", () => now);
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
  const event = { category: "Rezervace", action: "Storno dokončeno", name: "22.12.2026 10:30" } as const;
  const options = { enabled: true, matomoUrl: "https://matomo.example.test/private-token", siteId: "999" };
  let calls = 0;
  const sendStatus = (status: number) => sendBookingManagementEvent(event, {
    ...options,
    fetchImpl: async () => { calls += 1; return new Response(null, { status }); },
  });

  await sendStatus(204);
  assert.equal(logs.length, 0);
  for (const status of [400, 403, 429, 500]) {
    now += 60_001;
    await sendStatus(status);
    assert.equal((logs.at(-1)?.[1] as { failure: string; status: number }).failure, "http");
    assert.equal((logs.at(-1)?.[1] as { status: number }).status, status);
  }
  await sendStatus(500);
  await sendStatus(500);
  assert.equal(logs.length, 4);
  now += 60_001;
  await sendStatus(500);
  assert.equal((logs.at(-1)?.[1] as { suppressed: number }).suppressed, 2);

  await sendBookingManagementEvent(event, {
    ...options,
    fetchImpl: async () => { calls += 1; throw new Error("synthetic@example.test private-token"); },
  });
  assert.equal((logs.at(-1)?.[1] as { failure: string }).failure, "network");
  await sendBookingManagementEvent(event, {
    ...options,
    fetchImpl: (_url, init) => new Promise<Response>((_resolve, reject) => {
      calls += 1;
      init?.signal?.addEventListener("abort", () => reject(new Error("synthetic timeout")), { once: true });
    }),
  });
  assert.equal((logs.at(-1)?.[1] as { failure: string }).failure, "timeout");
  assert.equal(calls, 10);
  const serialized = JSON.stringify(logs);
  assert.doesNotMatch(serialized, /synthetic@example\.test|private-token|22\.12\.2026|matomo\.example/);
});

test("vypnuté Matomo ani neúplná konfigurace nevolají síť", async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => { calls += 1; return new Response(null, { status: 204 }); };
  const event = { category: "Rezervace", action: "Storno dokončeno", name: "22.12.2026 10:30" } as const;
  await sendBookingManagementEvent(event, { enabled: false, matomoUrl: "https://example.test", siteId: "999", fetchImpl });
  await sendBookingManagementEvent(event, { enabled: true, matomoUrl: "", siteId: "999", fetchImpl });
  await sendBookingManagementEvent(event, { enabled: true, matomoUrl: "https://example.test", siteId: "", fetchImpl });
  assert.equal(calls, 0);
});

test("všechny existující události správy se odešlou právě jednou se zachovaným názvem", async () => {
  const events = [
    { category: "Rezervace", action: "Storno otevřeno", name: "22.12.2026 10:30" },
    { category: "Rezervace", action: "Storno odesláno", name: "22.12.2026 10:30" },
    { category: "Rezervace", action: "Storno dokončeno", name: "22.12.2026 10:30" },
    { category: "Správa rezervace", action: "Změna termínu otevřena", name: "22.12.2026 10:30" },
    { category: "Správa rezervace", action: "Změna termínu odeslána", name: "22.12.2026 10:30" },
    { category: "Správa rezervace", action: "Změna termínu dokončena", name: "22.12.2026 10:30" },
    { category: "Správa rezervace", action: "Datum vybráno", name: "2026-12-22" },
    { category: "Správa rezervace", action: "Čas vybrán", name: "10:30 – 11:30" },
  ] as const;
  const bodies: URLSearchParams[] = [];
  for (const event of events) {
    await sendBookingManagementEvent(event, {
      enabled: true, matomoUrl: "https://matomo.example.test", siteId: "999",
      visitorId: "0123456789abcdef",
      fetchImpl: async (_url, init) => { bodies.push(new URLSearchParams(String(init?.body))); return new Response(null, { status: 204 }); },
    });
  }
  assert.equal(bodies.length, events.length);
  for (let index = 0; index < events.length; index += 1) {
    assert.equal(bodies[index].get("e_c"), events[index].category);
    assert.equal(bodies[index].get("e_a"), events[index].action);
    assert.equal(bodies[index].get("e_n"), events[index].name);
    assert.equal(bodies[index].get("_id"), "0123456789abcdef");
  }
});


