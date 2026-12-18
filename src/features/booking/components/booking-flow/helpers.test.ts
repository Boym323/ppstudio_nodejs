import assert from "node:assert/strict";
import test from "node:test";

import {
  findInitialSelectedService,
  getSlotHour,
  formatSlotTime,
  getSlotDateKey,
  getCalendarCells,
  matchesDayPart,
  shouldClearSelectedTimeForDate,
  shouldTrackPrefilledServiceSelectionEvent,
} from "./helpers";

test("kalendářní mřížka začíná pondělím a doplňuje prázdné buňky do celých týdnů", () => {
  assert.deepEqual(getCalendarCells("2026-02"), [
    null, null, null, null, null, null,
    ...Array.from({ length: 28 }, (_, index) => `2026-02-${String(index + 1).padStart(2, "0")}`),
    null,
  ]);
  assert.deepEqual(getCalendarCells("2026-01").slice(0, 3), [null, null, null]);
  assert.equal(getCalendarCells("2026-01").length % 7, 0);
  assert.deepEqual(getCalendarCells("neplatny-mesic"), []);
});

test("klient veřejné rezervace zobrazí katalogové ISO časy jako čas salonu v Praze", () => {
  const winterStartsAt = "2026-01-15T08:00:00.000Z";
  const summerStartsAt = "2026-07-15T07:00:00.000Z";

  assert.equal(getSlotDateKey(winterStartsAt), "2026-01-15");
  assert.equal(formatSlotTime(winterStartsAt), "09:00");
  assert.equal(getSlotDateKey(summerStartsAt), "2026-07-15");
  assert.equal(formatSlotTime(summerStartsAt), "09:00");
  assert.equal(getSlotHour(winterStartsAt), 9);
  assert.equal(getSlotHour(summerStartsAt), 9);
});

test("filtr části dne dělí začátky ve 12:00 pražského času v zimě i v létě", () => {
  for (const [beforeNoon, noon] of [
    ["2026-01-15T10:59:00Z", "2026-01-15T11:00:00Z"],
    ["2026-07-15T09:59:00Z", "2026-07-15T10:00:00Z"],
  ]) {
    assert.equal(matchesDayPart(beforeNoon, "morning"), true);
    assert.equal(matchesDayPart(beforeNoon, "afternoon"), false);
    assert.equal(matchesDayPart(noon, "morning"), false);
    assert.equal(matchesDayPart(noon, "afternoon"), true);
    assert.equal(matchesDayPart(noon, "anytime"), true);
  }
});

test("změna data ruší slot jen tehdy, když patří k jinému dni", () => {
  assert.equal(shouldClearSelectedTimeForDate("", "2026-01-15"), false);
  assert.equal(shouldClearSelectedTimeForDate("2026-01-15", "2026-01-15"), false);
  assert.equal(shouldClearSelectedTimeForDate("2026-01-15", "2026-01-16"), true);
});

test("findInitialSelectedService vrátí odpovídající katalogovou službu pro platný slug", () => {
  const selectedService = findInitialSelectedService(
    [
      {
        id: "service-1",
        categoryName: "Řasy",
        name: "Lash lifting",
        slug: "lash-lifting",
        shortDescription: null,
        durationMinutes: 60,
        cleanupBlockMinutes: 0,
        priceFromCzk: 1200,
      },
      {
        id: "service-2",
        categoryName: "Obočí",
        name: "Laminace obočí",
        slug: "laminace-oboci",
        shortDescription: null,
        durationMinutes: 45,
        cleanupBlockMinutes: 0,
        priceFromCzk: 990,
      },
    ],
    "laminace-oboci",
  );

  assert.equal(selectedService?.id, "service-2");
});

test("findInitialSelectedService ignoruje chybějící nebo prázdné slugy", () => {
  const services = [
    {
      id: "service-1",
      categoryName: "Řasy",
      name: "Lash lifting",
      slug: "lash-lifting",
      shortDescription: null,
      durationMinutes: 60,
      cleanupBlockMinutes: 0,
      priceFromCzk: 1200,
    },
  ];

  assert.equal(findInitialSelectedService(services, "neznamy-slug"), undefined);
  assert.equal(findInitialSelectedService(services, "   "), undefined);
});

test("shouldTrackPrefilledServiceSelectionEvent tracks prefilled service from query once", () => {
  const selectedService = {
    id: "service-1",
    categoryName: "Řasy",
    name: "Lash lifting",
    slug: "lash-lifting",
    shortDescription: null,
    durationMinutes: 60,
    cleanupBlockMinutes: 0,
    priceFromCzk: 1200,
  };

  assert.equal(
    shouldTrackPrefilledServiceSelectionEvent("lash-lifting", selectedService, false),
    true,
  );
  assert.equal(
    shouldTrackPrefilledServiceSelectionEvent("lash-lifting", selectedService, true),
    false,
  );
});

test("shouldTrackPrefilledServiceSelectionEvent returns false without query service or selected service", () => {
  const selectedService = {
    id: "service-2",
    categoryName: "Obočí",
    name: "Laminace obočí",
    slug: "laminace-oboci",
    shortDescription: null,
    durationMinutes: 45,
    cleanupBlockMinutes: 0,
    priceFromCzk: 990,
  };

  assert.equal(
    shouldTrackPrefilledServiceSelectionEvent(undefined, selectedService, false),
    false,
  );
  assert.equal(
    shouldTrackPrefilledServiceSelectionEvent("laminace-oboci", undefined, false),
    false,
  );
});
