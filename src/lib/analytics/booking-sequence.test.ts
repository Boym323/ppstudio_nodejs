import assert from "node:assert/strict";
import test from "node:test";

import { isBookingSequence, summarizeBookingSequence } from "./booking-sequence";
import { summarizeMarketingVisits } from "./marketing-diagnostics";

const page = (position = 1, url = "https://ppstudio.cz/rezervace", timestamp = 100) => ({
  type: "action", url, pageviewPosition: position, idpageview: "page-" + position, timestamp,
});
const event = (eventAction: string, eventName: string, timestamp: number, position = 1) => ({
  type: "event", eventCategory: "Rezervace", eventAction, eventName, timestamp,
  pageviewPosition: position, idpageview: "page-" + position,
});
const visit = (actionDetails: Record<string, unknown>[]) => ({ actionDetails });
const service = (timestamp = 101, position = 1, slug = "skin-balance") => event("Služba vybrána", slug, timestamp, position);
const time = (timestamp = 102, position = 1, slug = "skin-balance", slot = "16:00–17:00") =>
  event("Čas vybrán", "2027-01-06 | " + slot + " | " + slug + " | 60min", timestamp, position);
const contact = (timestamp = 103, position = 1, slug = "skin-balance") => event("Kontakt zahájen", slug, timestamp, position);
const submitted = (timestamp = 104, position = 1, slug = "skin-balance") => event("Odeslána rezervace", slug, timestamp, position);
const created = (timestamp = 105, position = 1, slug = "skin-balance") => event("Vytvořena", slug, timestamp, position);
const steps = (opened: number, service: number, time: number, contact: number, submitted: number, created: number) =>
  ({ opened, service, time, contact, submitted, created });

test("úplná pozorovaná posloupnost a opakované události se počítají nejvýše jednou za návštěvu", () => {
  const result = summarizeBookingSequence([visit([page(), service(), time(), time(), contact(), contact(), submitted(), created(), created()]),
    visit([page(), page(2, "https://ppstudio.cz/rezervace", 200), service(201, 2)])]);
  assert.deepEqual(result, { candidateVisits: 2, invalidVisits: 0, unlinkedVisits: 0, prefilledVisits: 0, steps: steps(2, 2, 1, 1, 1, 1) });
  assert.equal(isBookingSequence(result), true);
});

test("předvyplnění včetně staršího názvu není ruční volbou a samo nedokládá čas", () => {
  const result = summarizeBookingSequence([visit([page(), event("Služba předvyplněna", "skin-balance", 101)]),
    visit([page(), event("Služba vybrána", "skin-balance | předvybraná", 101), time(), contact()])]);
  assert.equal(result.prefilledVisits, 2);
  assert.deepEqual(result.steps, steps(2, 2, 1, 1, 0, 0));
});

test("přeskočené kroky obnoveného konceptu, cizí služba ani pozdější stránka nedoplňují chybějící posloupnost", () => {
  const result = summarizeBookingSequence([
    visit([page(), time(), contact(), submitted(), created()]),
    visit([page(), service(), time(102, 1, "skin-ritual"), contact(103, 1, "skin-ritual")]),
    visit([page(), service(), time(), page(2, "https://ppstudio.cz/rezervace", 200), contact(201, 2), submitted(202, 2), created(203, 2)]),
  ]);
  assert.equal(result.unlinkedVisits, 3);
  assert.deepEqual(result.steps, steps(3, 2, 1, 0, 0, 0));
});

test("změna služby či termínu vyžaduje nové doložení navazujících kroků", () => {
  const result = summarizeBookingSequence([
    visit([page(), service(), time(), contact(), event("Služba změněna", "skin-ritual", 104), submitted(105, 1, "skin-ritual"), created(106, 1, "skin-ritual")]),
    visit([page(), service(), time(), contact(), time(104, 1, "skin-balance", "17:00–18:00"), submitted(105), created(106)]),
  ]);
  assert.equal(result.unlinkedVisits, 2);
  assert.deepEqual(result.steps, steps(2, 2, 2, 2, 0, 0));
});

test("chybějící vazba na pageview se nedoplňuje a neplatné pořadí není nulový funnel", () => {
  const result = summarizeBookingSequence([
    visit([page(), { ...service(), idpageview: "other" }, time()]),
    visit([page(), service(104), time(102)]),
    visit([page(2), service(101, 2)]),
    visit([page(), { ...page(2, "https://ppstudio.cz/rezervace", 200), idpageview: "page-1" }]),
    visit([page(), { ...service(), timestamp: null }]),
    visit([created()]),
  ]);
  assert.equal(result.candidateVisits, 6);
  assert.equal(result.invalidVisits, 4);
  assert.equal(result.unlinkedVisits, 2);
  assert.deepEqual(result.steps, steps(1, 0, 0, 0, 0, 0));
  assert.equal(isBookingSequence(result), true);
});

test("shodná sekunda zachovává zaznamenané pořadí a návštěva není rozdělena o půlnoci", () => {
  const result = summarizeBookingSequence([
    visit([page(1, "https://ppstudio.cz/rezervace/", 86399), service(86399), time(86400), contact(86400), submitted(86400), created(86400)]),
    visit([page(), time(101), service(101), contact(101)]),
  ]);
  assert.equal(result.unlinkedVisits, 1);
  assert.deepEqual(result.steps, steps(2, 2, 1, 1, 1, 1));
});

test("sekvence používá stejnou filtrovanou kohortu jako marketing a nevydává URL ani interní identifikátory", () => {
  const actions = [page(1, "https://ppstudio.cz/rezervace?private=synthetic-secret"), service(), time(), contact(), submitted(), created()];
  const base = { provider: "Vodafone", operatingSystemCode: "IOS", referrerType: "direct", referrerName: "", actionDetails: actions };
  const report = summarizeMarketingVisits([base, { ...base, provider: "Facebook, Inc.", operatingSystemCode: "LIN" }], 1, new Set());
  const sequence = report.details?.bookingSequence;
  assert.ok(sequence);
  assert.deepEqual(sequence.steps, steps(1, 1, 1, 1, 1, 1));
  assert.equal(JSON.stringify(sequence).includes("synthetic-secret"), false);
  assert.equal(JSON.stringify(sequence).includes("page-1"), false);
  assert.equal(summarizeMarketingVisits([base], 2, new Set()).details, null);
  assert.equal(isBookingSequence({ ...sequence, steps: { ...sequence.steps, created: 2 } }), false);
  assert.equal(isBookingSequence({ ...sequence, invalidVisits: 2 }), false);
  assert.equal(isBookingSequence({ ...sequence, prefilledVisits: 2 }), false);
  assert.equal(isBookingSequence({ ...sequence, steps: { ...sequence.steps, opened: 0 } }), false);
});

test("ověřená prázdná kohorta se odlišuje od neplatné sekvence", () => {
  const empty = summarizeBookingSequence([visit([page(1, "https://ppstudio.cz/sluzby")])]);
  assert.deepEqual(empty.steps, steps(0, 0, 0, 0, 0, 0));
  assert.equal(empty.candidateVisits, 0);
  assert.equal(isBookingSequence(empty), true);
  assert.equal(isBookingSequence(null), false);
});
