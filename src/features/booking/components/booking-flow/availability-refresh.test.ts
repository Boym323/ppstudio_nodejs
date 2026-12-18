import assert from "node:assert/strict";
import test from "node:test";
import { AvailabilitySlotServiceRestrictionMode } from "@/generated/prisma/browser";

import {
  getAvailableDateKeysForAvailability,
  canApplyAvailabilityRefresh,
  getAvailabilityRefreshKey,
  getServiceDateSelection,
  getRefreshedDateSelection,
  getRefreshedSelectedDateKey,
  isPublicBookingAvailabilityError,
  isRescheduleAvailabilityError,
} from "./availability-refresh";

test("obnovení veřejné rezervace reaguje jen na konflikty termínu", () => {
  assert.equal(isPublicBookingAvailabilityError("SLOT_UNAVAILABLE", 2), true);
  assert.equal(isPublicBookingAvailabilityError("SLOT_NOT_ALLOWED", 2), true);
  assert.equal(isPublicBookingAvailabilityError("SLOT_TOO_SHORT", 2), true);
  assert.equal(isPublicBookingAvailabilityError("BOOKING_CONFLICT", 2), true);
  assert.equal(isPublicBookingAvailabilityError("BOOKING_CONFLICT", 3), false);
  assert.equal(isPublicBookingAvailabilityError("VOUCHER_INVALID", 3), false);
  assert.equal(isPublicBookingAvailabilityError("VALIDATION_ERROR", 3), false);
  assert.equal(isPublicBookingAvailabilityError("UNEXPECTED_ERROR", 4), false);
});

test("obnovení klientského přesunu reaguje i na souběžnou změnu rezervace", () => {
  assert.equal(isRescheduleAvailabilityError("CONFLICT"), true);
  assert.equal(isRescheduleAvailabilityError("CONCURRENT_MODIFICATION"), true);
  assert.equal(isRescheduleAvailabilityError("SAME_TERM"), false);
  assert.equal(isRescheduleAvailabilityError("INVALID_DATE_TIME"), false);
});

test("jedna serverová chyba má jeden automatický refresh bez ohledu na další kliknutí", () => {
  const first = getAvailabilityRefreshKey({
    availabilityErrorId: "response-1",
    retry: 0,
    isSubmitting: false,
  });

  assert.equal(first, "response-1:0");
  assert.equal(
    getAvailabilityRefreshKey({ availabilityErrorId: "response-1", retry: 0, isSubmitting: false }),
    first,
  );
  assert.equal(
    getAvailabilityRefreshKey({ availabilityErrorId: "response-2", retry: 0, isSubmitting: false }),
    "response-2:0",
  );
  assert.equal(
    getAvailabilityRefreshKey({ availabilityErrorId: "response-1", retry: 0, isSubmitting: true }),
    null,
  );
});

test("ruční retry má samostatný klíč stejné serverové chyby", () => {
  assert.equal(
    getAvailabilityRefreshKey({ availabilityErrorId: "response-1", retry: 1, isSubmitting: false }),
    "response-1:1",
  );
});

test("pozdní refresh nemění novější uživatelskou volbu", () => {
  assert.equal(canApplyAvailabilityRefresh(4, 4), true);
  assert.equal(canApplyAvailabilityRefresh(4, 5), false);
});

test("po obnovení zůstává vybraný den jen pokud má skutečně volný čas", () => {
  const availableDates = ["2026-08-05", "2026-08-07"];

  assert.equal(getRefreshedSelectedDateKey("2026-08-07", availableDates), "2026-08-07");
  assert.equal(getRefreshedSelectedDateKey("2026-08-06", availableDates), "2026-08-05");
  assert.equal(getRefreshedSelectedDateKey("2026-08-06", []), "");
});

test("po obnovení se nikdy nevrací zaniklý den ani se nevybírá konkrétní čas", () => {
  const availableDates = ["2026-08-06", "2026-08-08"];

  assert.equal(getRefreshedSelectedDateKey("2026-08-05", availableDates), "2026-08-06");
  assert.equal(getRefreshedSelectedDateKey("", availableDates), "2026-08-06");
});

test("veřejná rezervace po zániku říjnového dne vybere září a zobrazí září", () => {
  const selection = getRefreshedDateSelection("2026-10-12", ["2026-09-18", "2026-10-20"]);

  assert.deepEqual(selection, {
    selectedDateKey: "2026-09-18",
    visibleMonthKey: "2026-09",
  });
});

test("klientský přesun po zániku říjnového dne vybere září a zobrazí září", () => {
  const selection = getRefreshedDateSelection("2026-10-12", ["2026-09-18", "2026-10-20"]);

  assert.deepEqual(selection, {
    selectedDateKey: "2026-09-18",
    visibleMonthKey: "2026-09",
  });
});

test("výpočet dostupných dnů používá nový katalog, službu a volné časy", () => {
  const catalog = {
    slots: [
      {
        id: "slot-zari",
        startsAt: "2026-09-18T08:00:00.000Z",
        endsAt: "2026-09-18T10:00:00.000Z",
        publicNote: null,
        capacity: 1,
        serviceRestrictionMode: AvailabilitySlotServiceRestrictionMode.ANY,
        allowedServiceIds: [],
        bookedIntervals: [],
      },
      {
        id: "slot-rijen-nekompatibilni",
        startsAt: "2026-10-20T08:00:00.000Z",
        endsAt: "2026-10-20T10:00:00.000Z",
        publicNote: null,
        capacity: 1,
        serviceRestrictionMode: AvailabilitySlotServiceRestrictionMode.SELECTED,
        allowedServiceIds: ["other-service"],
        bookedIntervals: [],
      },
    ],
  };

  assert.deepEqual(
    getAvailableDateKeysForAvailability(catalog, "service-1", 60, 0),
    ["2026-09-18"],
  );
  assert.deepEqual(
    getAvailableDateKeysForAvailability(
      catalog,
      "service-1",
      60,
      0,
      "2026-09-18T08:00:00.000Z",
    ),
    ["2026-09-18"],
  );
});

test("změna služby zachová dostupný den a jinak vybere první dostupný den", () => {
  const catalog = {
    services: [
      { id: "service-1", durationMinutes: 60, cleanupBlockMinutes: 0 },
      { id: "service-2", durationMinutes: 60, cleanupBlockMinutes: 0 },
    ],
    slots: [
      {
        id: "slot-zari",
        startsAt: "2026-09-18T08:00:00.000Z",
        endsAt: "2026-09-18T10:00:00.000Z",
        publicNote: null,
        capacity: 1,
        serviceRestrictionMode: AvailabilitySlotServiceRestrictionMode.SELECTED,
        allowedServiceIds: ["service-1"],
        bookedIntervals: [],
      },
      {
        id: "slot-rijen",
        startsAt: "2026-10-20T08:00:00.000Z",
        endsAt: "2026-10-20T10:00:00.000Z",
        publicNote: null,
        capacity: 1,
        serviceRestrictionMode: AvailabilitySlotServiceRestrictionMode.SELECTED,
        allowedServiceIds: ["service-2"],
        bookedIntervals: [],
      },
    ],
  };

  assert.deepEqual(getServiceDateSelection("2026-09-18", catalog, "service-1"), {
    selectedDateKey: "2026-09-18",
    visibleMonthKey: "2026-09",
  });
  assert.deepEqual(getServiceDateSelection("2026-09-18", catalog, "service-2"), {
    selectedDateKey: "2026-10-20",
    visibleMonthKey: "2026-10",
  });
  assert.deepEqual(getServiceDateSelection("2026-09-18", catalog, "missing-service"), {
    selectedDateKey: "",
    visibleMonthKey: "",
  });
});
