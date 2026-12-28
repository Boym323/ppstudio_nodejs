import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";

import { AvailabilitySlotServiceRestrictionMode } from "@/generated/prisma/browser";
import { buildSlotTimeOptions } from "../../src/features/booking/lib/booking-time-slots";
import { formatDateKeyLabel } from "../../src/features/booking/components/booking-flow/helpers";

type Service = {
  id: string;
  categoryName: string;
  name: string;
  slug: string;
  shortDescription: string | null;
  durationMinutes: number;
  cleanupBlockMinutes: number;
  priceFromCzk: number | null;
};

const services: Service[] = [
  {
    id: "service-lashes",
    categoryName: "Řasy",
    name: "Lash lifting",
    slug: "lash-lifting",
    shortDescription: null,
    durationMinutes: 60,
    cleanupBlockMinutes: 0,
    priceFromCzk: 1200,
  },
  {
    id: "service-brows",
    categoryName: "Obočí",
    name: "Tvarování obočí",
    slug: "tvarovani-oboci",
    shortDescription: null,
    durationMinutes: 60,
    cleanupBlockMinutes: 0,
    priceFromCzk: 700,
  },
];

const slots = [
  {
    id: "slot-monday",
    startsAt: "2027-01-11T09:00:00.000Z",
    endsAt: "2027-01-11T11:00:00.000Z",
  },
  {
    id: "slot-monday-afternoon",
    startsAt: "2027-01-11T12:00:00.000Z",
    endsAt: "2027-01-11T14:00:00.000Z",
  },
  {
    id: "slot-tuesday",
    startsAt: "2027-01-12T09:00:00.000Z",
    endsAt: "2027-01-12T11:00:00.000Z",
  },
];

const catalog = {
  services,
  slots: slots.map((slot) => ({
    ...slot,
    publicNote: null,
    capacity: 1,
    serviceRestrictionMode: AvailabilitySlotServiceRestrictionMode.ANY,
    allowedServiceIds: [],
    bookedIntervals: [],
  })),
  scheduleOptimization: {
    globalAutoLunchEnabled: false,
    dayLunchModes: {},
    publishedAvailability: [],
    bookedIntervals: [],
  },
};

const bookingFlowPath = "./src/features/booking/components/booking-flow.tsx";
let browser: Browser;
let flowBundle: string;

const actionMocks = {
  "@/features/booking/actions/create-public-booking": `
    export async function createPublicBookingAction(_previous, _formData) {
      const state = window.__bookingTest;
      state.submitCalls += 1;
      if (state.deferSubmit) {
        return new Promise((resolve) => {
          state.releaseSubmit = () => {
            state.releaseSubmit = undefined;
            resolve(state.submitResult ?? { status: "idle" });
          };
        });
      }
      return state.submitResult ?? { status: "idle" };
    }
  `,
  "@/features/booking/actions/refresh-public-booking-catalog": `
    export async function refreshPublicBookingCatalogAction() {
      const state = window.__bookingTest;
      state.refreshCalls += 1;
      if (state.deferRefresh) {
        return new Promise((resolve) => {
          state.releaseRefresh = () => resolve({ catalog: state.nextCatalog ?? state.catalog });
        });
      }
      return { catalog: state.nextCatalog ?? state.catalog };
    }
  `,
  "@/features/booking/actions/validate-public-booking-voucher": `
    export async function validatePublicBookingVoucherAction({ code, serviceId }) {
      const state = window.__bookingTest;
      state.voucherCalls.push({ code, serviceId });
      if (code === "TEST-INVALID") return { ok: false, reason: "NOT_FOUND" };
      if (code === "TEST-ERROR") throw new Error("Synthetic error");
      return { ok: true, code, displayLabel: "Hodnotový poukaz" };
    }
  `,
};

const browserMocks = {
  "@/features/analytics/matomo": `
    export function trackBookingEvent(...event) { window.__bookingTest.events.push(["booking", ...event]); }
    export function trackBookingVoucherVerification(action) { window.__bookingTest.events.push(["voucher", action]); }
    export function trackMatomoEvent(...event) { window.__bookingTest.events.push(["matomo", ...event]); }
  `,
  "@/features/analytics/meta-pixel": `
    export function trackMetaPixelCustomEvent(...event) { window.__bookingTest.events.push(["meta-custom", ...event]); }
    export function trackMetaPixelStandardEvent(...event) { window.__bookingTest.events.push(["meta-standard", ...event]); }
  `,
  "next/link": `
    import React from "react";
    export default function Link({ href, ...props }) { return React.createElement("a", { href, ...props }); }
  `,
};

before(async () => {
  const buildResult = await build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { BookingFlow } from "${bookingFlowPath}";
        globalThis.mountBookingFlow = (props) => {
          const root = createRoot(document.getElementById("root"));
          root.render(React.createElement(BookingFlow, props));
          return root;
        };
      `,
      resolveDir: process.cwd(),
      sourcefile: "booking-flow-test-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    tsconfig: "tsconfig.json",
    write: false,
    plugins: [{
      name: "booking-flow-test-fixtures",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /.*/ }, (args) => {
          if (args.path in actionMocks || args.path in browserMocks) {
            return { path: args.path, namespace: "booking-flow-test" };
          }
          return undefined;
        });
        pluginBuild.onLoad({ filter: /.*/, namespace: "booking-flow-test" }, (args) => ({
          contents: actionMocks[args.path as keyof typeof actionMocks]
            ?? browserMocks[args.path as keyof typeof browserMocks],
          loader: "js",
          resolveDir: process.cwd(),
        }));
      },
    }],
  });

  flowBundle = buildResult.outputFiles[0]?.text ?? "";
  assert.ok(flowBundle, "BookingFlow fixture se musí úspěšně zabalit pro samostatný browser test.");
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
});

async function openBookingFlow(options: {
  initialSelectedServiceSlug?: string;
  initialVoucherCode?: string;
  draft?: Record<string, unknown>;
  submitResult?: Record<string, unknown>;
  deferRefresh?: boolean;
  deferSubmit?: boolean;
  nextCatalog?: typeof catalog;
  catalog?: typeof catalog;
} = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 240 } });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => console.error("booking-flow fixture page error", error));
  page.on("console", (message) => { if (message.type() === "error") console.error("booking-flow fixture console", message.text()); });
  await page.route("http://booking-flow.test/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: '<main id="root"></main>',
  }));
  await page.goto("http://booking-flow.test/");
  await page.evaluate(({ storedDraft }) => {
    const scrollCalls: unknown[] = [];
    window.__bookingTest = {
      catalog: null,
      nextCatalog: null,
      events: [],
      refreshCalls: 0,
      submitCalls: 0,
      voucherCalls: [],
      deferRefresh: false,
      deferSubmit: false,
      submitResult: null,
      scrollCalls,
    };
    window.scrollTo = ((...args: unknown[]) => scrollCalls.push(args[0])) as typeof window.scrollTo;
    if (storedDraft) {
      window.sessionStorage.setItem("ppstudio:booking-draft:v1", JSON.stringify(storedDraft));
    }
  }, {
    storedDraft: options.draft
      ? { version: 1, savedAt: Date.now(), ...options.draft }
      : null,
  });
  await page.addScriptTag({ content: flowBundle });
  await page.evaluate((fixture) => {
    Object.assign(window.__bookingTest, fixture);
    window.mountBookingFlow({
      catalog: fixture.catalog,
      initialSelectedServiceSlug: fixture.initialSelectedServiceSlug,
      initialVoucherCode: fixture.initialVoucherCode,
      bookingEntrySource: "direct_booking",
      salonProfile: { name: "PP Studio", email: "studio@example.test", phone: "+420700000000" },
    });
  }, {
    catalog: options.catalog ?? catalog,
    nextCatalog: options.nextCatalog ?? null,
    initialSelectedServiceSlug: options.initialSelectedServiceSlug,
    initialVoucherCode: options.initialVoucherCode,
    submitResult: options.submitResult ?? null,
    deferRefresh: options.deferRefresh ?? false,
    deferSubmit: options.deferSubmit ?? false,
  });
  await page.getByRole("heading", { name: "Vyberte termín" }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(100);
  return page;
}

function slotButton(page: Page, dateKey: string, localTime: string) {
  return page.getByRole("button", { name: new RegExp(`${localTime} \\(${dateKey}\\)$`) }).first();
}

test("ruční volba služby a doporučení rozlišují opakování a skutečnou změnu", async () => {
  const page = await openBookingFlow();
  try {
    const service = page.getByRole("button", { name: "Lash lifting" });
    await service.click();
    await service.click();
    const first = slotButton(page, "2027-01-11", "10:00");
    await first.click();
    await first.click();
    await slotButton(page, "2027-01-11", "13:00").click();
    await first.click();
    await page.getByRole("button", { name: "Obočí" }).click();
    await page.getByRole("button", { name: "Tvarování obočí" }).click();
    await page.getByRole("button", { name: "Řasy" }).click();
    await service.click();
    const events = await page.evaluate(() => window.__bookingTest.events.filter(
      ([category]) => category === "booking" || category === "matomo",
    ));
    assert.deepEqual(events.filter((event) => event[1]?.toString().startsWith("Služba ")), [
      ["booking", "Služba vybrána", "lash-lifting"],
      ["booking", "Služba změněna", "tvarovani-oboci"],
      ["booking", "Služba změněna", "lash-lifting"],
    ]);
    assert.equal(events.filter((event) => event[1] === "Rezervace zahájena").length, 1);
    assert.equal(events.filter((event) => event[1] === "Čas vybrán").length, 3);
    assert.equal(events.filter((event) => event[1] === "Doporučený termín vybrán").length, 3);
    assert.equal(events.filter((event) => event[2] === "Čas vybrán podle filtru").length, 3);
  } finally {
    await page.close();
  }
});

test("změna kategorie a služby smaže navazující výběry, zneplatní voucher a přesune fokus k termínu", async () => {
  const page = await openBookingFlow({
    initialSelectedServiceSlug: "lash-lifting",
    initialVoucherCode: "TEST-VOUCHER",
  });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.getByRole("button", { name: "Změnit službu" }).first().click();
    await page.getByRole("button", { name: "Obočí" }).click();

    await assertServiceAndTimeCleared(page);
    assert.equal(await page.getByLabel("Kód voucheru").inputValue(), "TEST-VOUCHER");

    const scrollCallsBeforeServiceChange = await page.evaluate(() => window.__bookingTest.scrollCalls.length);
    await page.getByRole("button", { name: "Tvarování obočí" }).click();
    await page.getByText("Tvarování obočí", { exact: true }).first().waitFor();
    await assertServiceAndTimeCleared(page, false);
    await page.waitForFunction(
      (previousCount) => window.__bookingTest.scrollCalls.length > previousCount,
      scrollCallsBeforeServiceChange,
    );

    const effects = await page.evaluate(() => ({
      voucherCalls: window.__bookingTest.voucherCalls,
      events: window.__bookingTest.events,
      scrollCalls: window.__bookingTest.scrollCalls,
    }));
    assert.ok(effects.voucherCalls.some((call) => call.serviceId === "service-brows"));
    assert.ok(effects.events.some((event) => event[0] === "booking" && event[1] === "Služba vybrána"));
    assert.ok(effects.scrollCalls.length > 0);
  } finally {
    await page.close();
  }
});

test("změna data a části dne zneplatní čas, který už do výběru nepatří", async () => {
  const page = await openBookingFlow({ initialSelectedServiceSlug: "lash-lifting" });
  try {
    await slotButton(page, "2027-01-11", "13:00").click();
    await page.getByRole("button", { name: `Vybrat den ${formatDateKeyLabel("2027-01-11")}` }).click();
    await assertSelectedTime(page, "13:00");

    await page.getByRole("button", { name: `Vybrat den ${formatDateKeyLabel("2027-01-12")}` }).click();
    await assertTimeCleared(page);

    await slotButton(page, "2027-01-12", "10:00").click();
    await page.getByRole("button", { name: "Odpoledne" }).click();
    await assertTimeCleared(page);
    await assertCurrentStep(page, 2);
  } finally {
    await page.close();
  }
});

test("výběr jiného slotu ponechá krok kontaktu a platný voucher a zaznamená oba výběry do Matomo", async () => {
  const page = await openBookingFlow({
    initialSelectedServiceSlug: "lash-lifting",
    initialVoucherCode: "TEST-VOUCHER",
  });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    await slotButton(page, "2027-01-11", "13:00").click();
    await assertCurrentStep(page, 3);
    await page.getByText("Poukaz je pro tuto službu ověřený: Hodnotový poukaz.").waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "booking-contact-full-name");

    const effects = await page.evaluate(() => ({
      timeEvents: window.__bookingTest.events.filter((event) => event[0] === "booking" && event[1] === "Čas vybrán"),
      focus: document.activeElement?.id,
      scrollCalls: window.__bookingTest.scrollCalls,
    }));
    assert.equal(effects.timeEvents.length, 2);
    assert.equal(effects.focus, "booking-contact-full-name");
    assert.ok(effects.scrollCalls.length > 0);
  } finally {
    await page.close();
  }
});

test("ověření voucheru měří jen skutečné pokusy bez kódu a bez duplicit při psaní", async () => {
  const page = await openBookingFlow({ initialSelectedServiceSlug: "lash-lifting" });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    const input = page.getByLabel("Kód voucheru");
    await input.fill("TEST");
    await input.fill("TEST-INVALID");
    const invalid = page.getByText("Tento poukaz momentálně nelze použít.").first();
    await invalid.waitFor();
    await input.fill("TEST-ERROR");
    await invalid.waitFor();
    await input.fill("TEST-VOUCHER");
    await page.getByText("Poukaz je pro tuto službu ověřený: Hodnotový poukaz.").waitFor();
    const events = await page.evaluate(() => window.__bookingTest.events.filter(([category]) => category === "voucher"));
    assert.deepEqual(events, [
      ["voucher", "Ověření zahájeno"], ["voucher", "Ověření neúspěšné"],
      ["voucher", "Ověření zahájeno"], ["voucher", "Ověření neúspěšné"],
      ["voucher", "Ověření zahájeno"], ["voucher", "Ověření úspěšné"],
    ]);
  } finally {
    await page.close();
  }
});

test("prázdná dostupnost zachová předvybranou službu a nabídne návrat k výběru služby", async () => {
  const page = await openBookingFlow({
    initialSelectedServiceSlug: "lash-lifting",
    catalog: { ...catalog, slots: [] },
  });
  try {
    await page.getByText("Pro tuto službu teď není publikovaný volný termín s dostatečnou délkou.").waitFor();
    await page.getByText("Lash lifting", { exact: true }).first().waitFor();
    const unavailableEvents = await page.evaluate(() => window.__bookingTest.events.filter(
      (event) => event[0] === "booking" && event[1] === "Služba bez volných termínů",
    ));
    assert.equal(unavailableEvents.length, 1);
    assert.equal(unavailableEvents[0]?.[2], "lash-lifting");

    await page.getByRole("button", { name: "Změnit službu" }).first().click();
    await page.getByRole("heading", { name: "Vyberte službu" }).waitFor();
    await page.getByRole("button", { name: "Lash lifting" }).waitFor();
  } finally {
    await page.close();
  }
});

test("předvybraná služba se zaznamená do Matomo právě jednou i po dalších přechodech", async () => {
  const page = await openBookingFlow({ initialSelectedServiceSlug: "lash-lifting" });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    const events = await page.evaluate(() => window.__bookingTest.events.filter(
      (event) => event[0] === "booking" && event[1] === "Služba předvyplněna",
    ));
    assert.equal(events.length, 1);
    assert.equal(events[0]?.[2], "lash-lifting");
  } finally {
    await page.close();
  }
});

test("klávesnicový výběr slotu přejde ke kontaktu a zachová kontakt při návratu k termínu", async () => {
  const page = await openBookingFlow({ initialSelectedServiceSlug: "lash-lifting" });
  try {
    const slot = slotButton(page, "2027-01-11", "10:00");
    await slot.focus();
    await slot.press("Enter");
    await assertCurrentStep(page, 3);
    await page.waitForFunction(() => document.activeElement?.id === "booking-contact-full-name");

    await page.getByLabel("Jméno a příjmení").fill("Testovací Klientka");
    await page.getByRole("button", { name: "Upravit" }).nth(1).click();
    await assertCurrentStep(page, 2);
    await assertSelectedTime(page, "10:00");
    await page.getByRole("button", { name: "Upravit" }).nth(2).click();
    await assertCurrentStep(page, 3);
    assert.equal(await page.getByLabel("Jméno a příjmení").inputValue(), "Testovací Klientka");
  } finally {
    await page.close();
  }
});

test("indikátor kroku zachovává mobilní a desktopový popisek při změně viewportu", async () => {
  const page = await openBookingFlow({ initialSelectedServiceSlug: "lash-lifting" });
  try {
    await page.getByText("2 ze 4 · Termín", { exact: true }).waitFor();
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.getByText("Krok 2 ze 4", { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 240 });
    await page.getByText("2 ze 4 · Termín", { exact: true }).waitFor();
  } finally {
    await page.close();
  }
});

async function contactEvents(page: Page) {
  return page.evaluate(() => window.__bookingTest.events.filter(
    (event) => event[0] === "booking" && ["Kontaktní krok dosažen", "Vyplňování kontaktu zahájeno", "Kontaktní údaje platné", "Kontaktní pole zahájeno", "Kontakt zobrazen", "Kontakt zahájen", "Kontakt vyplněn"].includes(String(event[1])),
  ));
}

test("výběr termínu, automatický fokus a opakovaný přechod do kontaktu neznamenají zadávání", async () => {
  const page = await openBookingFlow({ initialSelectedServiceSlug: "lash-lifting" });
  try {
    assert.deepEqual(await contactEvents(page), []);
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.waitForFunction(() => document.activeElement?.id === "booking-contact-full-name");
    await page.getByLabel("E-mail").focus();
    await page.getByLabel("Jméno a příjmení").fill("   ");
    await slotButton(page, "2027-01-11", "13:00").click();
    await page.getByRole("button", { name: "Doplnit kontakt", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.id === "booking-contact-full-name");

    assert.deepEqual(await contactEvents(page), [
      ["booking", "Kontaktní krok dosažen", "lash-lifting"],
    ]);
    const meta = await page.evaluate(() => window.__bookingTest.events.filter(
      (event) => event[0] === "meta-custom" && event[1] === "BookingContactStarted",
    ));
    assert.equal(meta.length, 1);
  } finally {
    await page.close();
  }
});

test("Matomo odliší skutečný vstup, neplatný kontakt, jeho opravu a přímé odeslání", async () => {
  const page = await openBookingFlow({ initialSelectedServiceSlug: "lash-lifting", deferSubmit: true });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.waitForFunction(() => document.activeElement?.id === "booking-contact-full-name");
    await page.getByLabel("Jméno a příjmení").fill("Testovací Klientka");
    await page.getByLabel("Jméno a příjmení").fill("Testovací Klientka Dvě");
    await page.getByLabel("E-mail").fill("neplatny");
    await page.getByLabel("E-mail").fill("klientka..test@example.test");
    await page.getByLabel("E-mail").blur();
    await page.getByText("Zadejte platný e-mail.", { exact: true }).waitFor();
    await page.getByLabel("Telefon").fill("12");
    await page.getByLabel("Poznámka k rezervaci").fill("Syntetický komentář");

    const started = [
      ["booking", "Kontaktní krok dosažen", "lash-lifting"],
      ["booking", "Vyplňování kontaktu zahájeno", "lash-lifting"],
      ["booking", "Kontaktní pole zahájeno", "jméno"],
      ["booking", "Kontaktní pole zahájeno", "e-mail"],
      ["booking", "Kontaktní pole zahájeno", "telefon"],
      ["booking", "Kontaktní pole zahájeno", "komentář"],
    ];
    assert.deepEqual(await contactEvents(page), started);

    await page.getByLabel("E-mail").fill("klientka@example.test");
    assert.deepEqual(await contactEvents(page), started);
    const note = page.getByLabel("Poznámka k rezervaci");
    await note.fill("A".repeat(601));
    await page.getByLabel("Telefon").fill("");
    await page.getByText("Poznámka je příliš dlouhá.", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    await assertCurrentStep(page, 3);
    assert.deepEqual(await contactEvents(page), started);
    await note.fill("A".repeat(600));
    await page.waitForFunction(() => window.__bookingTest.events.some((event) => event[1] === "Kontaktní údaje platné"));
    await page.getByLabel("E-mail").fill("neplatny");
    await page.getByLabel("E-mail").fill("klientka@example.test");
    await slotButton(page, "2027-01-11", "13:00").click();
    await assertCurrentStep(page, 3);

    await page.getByRole("button", { name: "Odeslat rezervaci", exact: true }).last().click();
    await page.waitForFunction(() => window.__bookingTest.submitCalls === 1);
    assert.deepEqual(await contactEvents(page), [
      ...started,
      ["booking", "Kontaktní údaje platné", "lash-lifting"],
    ]);
    const actions = await page.evaluate(() => window.__bookingTest.events.filter(
      (event) => event[0] === "booking",
    ).map((event) => event[1]));
    assert.ok(actions.indexOf("Kontaktní údaje platné") < actions.indexOf("Odeslána rezervace"));
    assert.ok(!actions.includes("Souhrn otevřen tlačítkem"));
    await page.evaluate(() => window.__bookingTest.releaseSubmit?.());
  } finally {
    await page.close();
  }
});

test("povinná a nepovinná kontaktní pole se měří odděleně i po dosažení platného kontaktu", async () => {
  const page = await openBookingFlow({ initialSelectedServiceSlug: "lash-lifting" });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.waitForFunction(() => document.activeElement?.id === "booking-contact-full-name");

    await page.getByLabel("Jméno a příjmení").fill("Testovací Klientka");
    await page.getByLabel("E-mail").fill("klientka@example.test");
    await page.waitForFunction(() => window.__bookingTest.events.some((event) => event[1] === "Kontaktní údaje platné"));
    const required = [
      ["booking", "Kontaktní krok dosažen", "lash-lifting"],
      ["booking", "Vyplňování kontaktu zahájeno", "lash-lifting"],
      ["booking", "Kontaktní pole zahájeno", "jméno"],
      ["booking", "Kontaktní pole zahájeno", "e-mail"],
      ["booking", "Kontaktní údaje platné", "lash-lifting"],
    ];
    assert.deepEqual(await contactEvents(page), required);

    await page.getByLabel("Telefon").focus();
    await page.getByLabel("Poznámka k rezervaci").fill("   ");
    assert.deepEqual(await contactEvents(page), required);

    await page.getByLabel("Telefon").fill("777 123 456");
    await page.getByLabel("Telefon").fill("");
    await page.getByLabel("Telefon").fill("777 123 457");
    await page.getByLabel("Poznámka k rezervaci").fill("Testovací komentář");
    await page.getByLabel("Poznámka k rezervaci").fill("");
    await page.getByLabel("Poznámka k rezervaci").fill("Druhý testovací komentář");

    assert.deepEqual(await contactEvents(page), [
      ...required,
      ["booking", "Kontaktní pole zahájeno", "telefon"],
      ["booking", "Kontaktní pole zahájeno", "komentář"],
    ]);
  } finally {
    await page.close();
  }
});

test("souhrn označí neplatné povinné kontaktní údaje a zachová fokus na formuláři", async () => {
  const page = await openBookingFlow({ initialSelectedServiceSlug: "lash-lifting" });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();

    await page.getByText("Vyplňte prosím jméno a příjmení.").waitFor();
    await page.getByText("Vyplňte prosím e-mail.").waitFor();
    assert.equal(await page.getByLabel("Jméno a příjmení").getAttribute("aria-invalid"), "true");
    assert.equal(await page.getByLabel("E-mail").getAttribute("aria-invalid"), "true");
    assert.equal(await page.getByLabel("Telefon").getAttribute("aria-invalid"), null);
    await page.waitForFunction(() => document.activeElement?.id === "booking-contact-full-name");
    assert.equal(await page.evaluate(() => window.__bookingTest.submitCalls), 0);
  } finally {
    await page.close();
  }
});

test("serverová chyba zobrazí odpověď, zachová kontakt a zaznamená neúspěšnou rezervaci", async () => {
  const page = await openBookingFlow({
    initialSelectedServiceSlug: "lash-lifting",
    submitResult: {
      status: "error",
      errorCode: "INTERNAL_ERROR",
      suggestedStep: 3,
      formError: "Testovací chyba serveru.",
      fieldErrors: { email: "Testovací chyba e-mailu." },
    },
  });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.getByLabel("Jméno a příjmení").fill("Testovací Klientka");
    await page.getByLabel("E-mail").fill("klientka@example.test");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    await page.getByRole("button", { name: "Odeslat rezervaci" }).first().click();

    await page.getByRole("alert").getByText("Testovací chyba serveru.").first().waitFor();
    await page.getByText("Testovací chyba e-mailu.").waitFor();
    assert.equal(await page.getByLabel("Jméno a příjmení").inputValue(), "Testovací Klientka");
    assert.equal(await page.getByLabel("E-mail").inputValue(), "klientka@example.test");
    const failures = await page.evaluate(() => window.__bookingTest.events.filter(
      (event) => event[0] === "booking" && event[1] === "Neúspěšná rezervace",
    ));
    assert.equal(failures.length, 1);
  } finally {
    await page.close();
  }
});

test("serverový úspěch zobrazí potvrzení a zaznamená stávající Matomo i Meta události", async () => {
  const page = await openBookingFlow({
    initialSelectedServiceSlug: "lash-lifting",
    submitResult: {
      status: "success",
      confirmation: {
        bookingId: "fixture-booking-1",
        serviceName: "Lash lifting",
        scheduledStartsAt: "2027-01-11T09:00:00.000Z",
        scheduledEndsAt: "2027-01-11T11:00:00.000Z",
        scheduledAtLabel: "11. ledna 2027 v 10:00",
        clientName: "Testovací Klientka",
        clientEmail: "klientka@example.test",
        manageReservationUrl: "https://booking.example.test/manage/fixture",
        cancellationUrl: "https://booking.example.test/cancel/fixture",
        emailDeliveryStatus: "logged",
      },
    },
  });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.getByLabel("Jméno a příjmení").fill("Testovací Klientka");
    await page.getByLabel("E-mail").fill("klientka@example.test");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    await page.getByRole("button", { name: "Odeslat rezervaci" }).first().click();

    await page.getByRole("heading", { name: "Rezervace přijata" }).waitFor();
    await page.getByText("Lash lifting", { exact: true }).waitFor();
    const effects = await page.evaluate(() => ({
      created: window.__bookingTest.events.filter(
        (event) => event[0] === "booking" && event[1] === "Vytvořena",
      ),
      scheduled: window.__bookingTest.events.filter(
        (event) => event[0] === "meta-standard" && event[1] === "Schedule",
      ),
      scrollCalls: window.__bookingTest.scrollCalls,
    }));
    const events = await page.evaluate(() => window.__bookingTest.events.filter(
      ([category]) => category === "booking" || category === "matomo",
    ));
    assert.doesNotMatch(JSON.stringify(events), /Testovací Klientka|klientka@example|fixture-booking|booking.example/);
    assert.deepEqual(events.filter((event) => event[2] === "Dokončení rezervace podle filtru"), [
      ["matomo", "Rezervace – část dne", "Dokončení rezervace podle filtru", "Kdykoliv", undefined],
    ]);
    assert.equal(effects.created.length, 1);
    assert.equal(effects.created[0]?.[2], "lash-lifting");
    assert.equal(effects.scheduled.length, 1);
    assert.ok(effects.scrollCalls.some((call) => typeof call === "object" && call !== null && "top" in call));
  } finally {
    await page.close();
  }
});

test("opakovaná validační chyba uzavře každý pokus a přijatý požadavek vyžaduje nový klíč", async () => {
  const page = await openBookingFlow({
    initialSelectedServiceSlug: "lash-lifting",
    deferSubmit: true,
    submitResult: { status: "error", errorCode: "VALIDATION_ERROR", suggestedStep: 4, formError: "Neplatné údaje." },
  });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.getByLabel("Jméno a příjmení").fill("Testovací Klientka");
    await page.getByLabel("E-mail").fill("klientka@example.test");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    const submit = page.getByRole("button", { name: "Odeslat rezervaci" }).first();
    const operationKey = page.locator('input[name="operationKey"]');
    const originalKey = await operationKey.inputValue();
    for (let attempt = 0; attempt < 2; attempt++) {
      await submit.click();
      await page.waitForFunction(() => typeof window.__bookingTest.releaseSubmit === "function");
      assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("ppstudio:booking-draft:v1") ?? "{}").submissionPending), true);
      await page.evaluate(() => window.__bookingTest.releaseSubmit?.());
      await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("ppstudio:booking-draft:v1") ?? "{}").submissionPending === false);
    }

    await page.evaluate(() => {
      window.__bookingTest.deferSubmit = false;
      window.__bookingTest.submitResult = { status: "replayed", formError: "Požadavek už byl přijat." };
    });
    await submit.click();
    const restart = page.getByRole("button", { name: "Po kontrole e-mailu pokračovat s novým požadavkem" });
    await restart.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
    assert.ok(await submit.isDisabled());
    await page.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
    assert.equal(await page.evaluate(() => window.__bookingTest.submitCalls), 3);
    await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("ppstudio:booking-draft:v1") ?? "{}").requiresNewRequest);
    const savedDraft = await page.evaluate(() => JSON.parse(sessionStorage.getItem("ppstudio:booking-draft:v1") ?? "{}"));
    const restored = await openBookingFlow({ draft: savedDraft });
    try {
      await restored.getByRole("button", { name: "Po kontrole e-mailu pokračovat s novým požadavkem" }).waitFor();
      await slotButton(restored, "2027-01-11", "10:00").click();
      await restored.getByRole("button", { name: "Zobrazit souhrn" }).click();
      assert.ok(await restored.getByRole("button", { name: "Odeslat rezervaci" }).first().isDisabled());
    } finally {
      await restored.close();
    }
    await restart.click();
    assert.notEqual(await operationKey.inputValue(), originalKey);
    assert.ok(await submit.isEnabled());
  } finally {
    await page.close();
  }
});

test("opakované odeslání během čekající serverové akce nevytvoří druhý požadavek", async () => {
  const page = await openBookingFlow({
    initialSelectedServiceSlug: "lash-lifting",
    deferSubmit: true,
  });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.getByLabel("Jméno a příjmení").fill("Testovací Klientka");
    await page.getByLabel("E-mail").fill("klientka@example.test");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    const submit = page.getByRole("button", { name: "Odeslat rezervaci" }).first();
    await submit.click();
    await page.waitForFunction(() => window.__bookingTest.submitCalls === 1);
    await page.waitForFunction(() => typeof window.__bookingTest.releaseSubmit === "function");

    await page.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__bookingTest.submitCalls), 1);

    await page.evaluate(() => window.__bookingTest.releaseSubmit?.());
    await page.waitForFunction(() => !window.__bookingTest.releaseSubmit);
  } finally {
    await page.close();
  }
});

test("validační chyba po obnově neuzavře dřívější odeslání s neznámým výsledkem", async () => {
  const operationKey = "4b4d5317-6a71-47bc-a7db-d12409d4ef63";
  const page = await openBookingFlow({
    draft: {
      operationKey, submissionPending: true, entryServiceSlug: "", serviceId: "service-lashes",
      timeOptionKey: "", fullName: "Testovací Klientka", email: "klientka@example.test", phone: "",
    },
    submitResult: { status: "error", errorCode: "VALIDATION_ERROR", suggestedStep: 4, formError: "Neplatné údaje." },
  });
  try {
    await page.getByText(/Výsledek předchozího odeslání/).waitFor();
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    await page.getByRole("button", { name: "Odeslat rezervaci" }).first().click();
    await page.getByText("Neplatné údaje.").first().waitFor();
    await page.getByLabel("Jméno a příjmení").fill("A".repeat(121));
    await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("ppstudio:booking-draft:v1") ?? "{}").fullName === "");
    const draft = await page.evaluate(() => JSON.parse(sessionStorage.getItem("ppstudio:booking-draft:v1") ?? "{}"));
    assert.equal(draft.submissionPending, true);
    assert.equal(draft.operationKey, operationKey);
  } finally {
    await page.close();
  }
});

test("draft obnoví kontakt a ověřený slot přes izolovaný refresh katalogu", async () => {
  const key = buildSlotTimeOptions(catalog.slots[0]!, 60, 0, [])[0]?.key;
  assert.ok(key);
  const page = await openBookingFlow({
    draft: {
      entryServiceSlug: "",
      serviceId: "service-lashes",
      timeOptionKey: key,
      fullName: "Testovací Klientka",
      email: "klientka@example.test",
      phone: "+420700000001",
    },
  });
  try {
    await page.getByText(/Rozpracované údaje jsme obnovili/).waitFor();
    assert.equal(await page.getByLabel("Jméno a příjmení").inputValue(), "Testovací Klientka");
    assert.equal(await page.getByLabel("E-mail").inputValue(), "klientka@example.test");
    await assertCurrentStep(page, 2);
    await page.getByRole("button", { name: /10:00 \(2027-01-11\)$/ }).first().waitFor();
    const refreshCalls = await page.evaluate(() => window.__bookingTest.refreshCalls);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(await contactEvents(page), []);
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.waitForFunction(() => window.__bookingTest.events.some((event) => event[1] === "Kontaktní údaje platné"));
    assert.deepEqual(await contactEvents(page), [
      ["booking", "Kontaktní krok dosažen", "lash-lifting"],
      ["booking", "Kontaktní údaje platné", "lash-lifting"],
    ]);
  } finally {
    await page.close();
  }
});

test("doporučení se při obnově konceptu měří až pro obnovenou službu", async () => {
  const page = await openBookingFlow({
    initialSelectedServiceSlug: "lash-lifting",
    deferRefresh: true,
    draft: {
      entryServiceSlug: "lash-lifting",
      serviceId: "service-brows",
      timeOptionKey: "",
      fullName: "Testovací Klientka",
      email: "klientka@example.test",
      phone: "",
    },
  });
  try {
    await page.waitForFunction(() => window.__bookingTest.refreshCalls === 1);
    await page.waitForTimeout(100);
    const beforeRestore = await page.evaluate(() => window.__bookingTest.events.filter(
      (event) => event[0] === "booking" && event[1] === "Doporučené termíny zobrazeny",
    ));
    assert.deepEqual(beforeRestore, []);

    await page.evaluate(() => window.__bookingTest.releaseRefresh?.());
    await page.getByText(/Rozpracované údaje jsme obnovili/).waitFor();
    await page.waitForFunction(() => window.__bookingTest.events.some(
      (event) => event[0] === "booking" && event[1] === "Doporučené termíny zobrazeny",
    ));
    const impressions = await page.evaluate(() => window.__bookingTest.events.filter(
      (event) => event[0] === "booking" && event[1] === "Doporučené termíny zobrazeny",
    ));
    assert.deepEqual(impressions, [["booking", "Doporučené termíny zobrazeny", "tvarovani-oboci"]]);
  } finally {
    await page.close();
  }
});

test("konfliktový refresh nepřepíše slot, který uživatel vybral po odeslání", async () => {
  const page = await openBookingFlow({
    initialSelectedServiceSlug: "lash-lifting",
    submitResult: {
      status: "error",
      errorCode: "BOOKING_CONFLICT",
      availabilityErrorId: "fixture-conflict-1",
      suggestedStep: 2,
      formError: "Testovací konflikt dostupnosti.",
    },
    deferRefresh: true,
  });
  try {
    await slotButton(page, "2027-01-11", "10:00").click();
    await page.getByLabel("Jméno a příjmení").fill("Testovací Klientka");
    await page.getByLabel("E-mail").fill("klientka@example.test");
    await page.getByRole("button", { name: "Zobrazit souhrn" }).click();
    const submitButton = page.getByRole("button", { name: "Odeslat rezervaci" }).first();
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((candidate) => candidate.textContent?.trim() === "Odeslat rezervaci");
      return Boolean(button && !button.disabled);
    });
    await submitButton.click();
    await page.waitForFunction(() => typeof window.__bookingTest.releaseRefresh === "function");

    await slotButton(page, "2027-01-11", "13:00").click();
    const refreshStatus = page.getByText("Aktualizujeme nabídku dostupných termínů…", { exact: true });
    await refreshStatus.waitFor({ state: "visible" });
    await page.evaluate(() => window.__bookingTest.releaseRefresh?.());
    await refreshStatus.waitFor({ state: "detached" });

    await assertCurrentStep(page, 3);
    assert.equal(
      await page.locator('button[data-booking-time-option="true"][aria-pressed="true"]').getAttribute("aria-label"),
      await page.getByRole("button", { name: /13:00 \(2027-01-11\)$/ }).nth(1).getAttribute("aria-label"),
    );
  } finally {
    await page.close();
  }
});

async function assertServiceAndTimeCleared(page: Page, expectNoService = true) {
  await assertTimeCleared(page);
  if (expectNoService) {
    await page.getByText("Doplňte kontaktní údaje", { exact: true }).waitFor();
  }
}

async function assertTimeCleared(page: Page) {
  await page.getByText("Zatím nevybráno", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Pokračovat", exact: true }).waitFor({ state: "detached" });
}

async function assertSelectedTime(page: Page, time: string) {
  await page.locator('button[data-booking-time-option="true"][aria-pressed="true"]')
    .filter({ hasText: time })
    .first()
    .waitFor();
}

async function assertCurrentStep(page: Page, step: number) {
  await page.getByText(`Krok ${step} ze 4`, { exact: true }).waitFor();
}

declare global {
  interface Window {
    __bookingTest: {
      catalog: typeof catalog | null;
      nextCatalog: typeof catalog | null;
      events: unknown[][];
      refreshCalls: number;
      submitCalls: number;
      voucherCalls: Array<{ code: string; serviceId: string }>;
      deferRefresh: boolean;
      deferSubmit: boolean;
      releaseSubmit?: () => void;
      submitResult: Record<string, unknown> | null;
      releaseRefresh?: () => void;
      scrollCalls: unknown[];
    };
    mountBookingFlow: (props: Record<string, unknown>) => unknown;
  }
}
