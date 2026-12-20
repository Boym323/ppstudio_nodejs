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


