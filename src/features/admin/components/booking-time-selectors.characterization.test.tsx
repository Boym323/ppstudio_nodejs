import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { BookingRescheduleTimeSelector } from "./booking-reschedule-time-selector";
import { BookingTimeSelector } from "./booking-time-selector";

const scheduleOptimization = {
  globalAutoLunchEnabled: false,
  dayLunchModes: {},
  publishedAvailability: [],
  bookedIntervals: [],
};

const slots = [{
  id: "slot-1",
  startsAt: "2027-01-18T08:00:00.000Z",
  endsAt: "2027-01-18T10:00:00.000Z",
  publicNote: null,
  capacity: 1,
  serviceRestrictionMode: "ANY" as const,
  allowedServiceIds: [],
  bookedIntervals: [],
}];

function renderCreate(overrides: Partial<Parameters<typeof BookingTimeSelector>[0]> = {}) {
  return renderToStaticMarkup(
    <BookingTimeSelector
      slots={slots}
      scheduleOptimization={scheduleOptimization}
      services={[{ id: "service-1", durationMinutes: 45, cleanupBlockMinutes: 0 }]}
      serviceId="service-1"
      selectionMode="slot"
      onSelectionModeChange={() => {}}
      slotId=""
      onSlotIdChange={() => {}}
      startsAt=""
      onStartsAtChange={() => {}}
      manualDate=""
      onManualDateChange={() => {}}
      manualTime=""
      onManualTimeChange={() => {}}
      {...overrides}
    />,
  );
}

function renderReschedule(overrides: Partial<Parameters<typeof BookingRescheduleTimeSelector>[0]> = {}) {
  return renderToStaticMarkup(
    <BookingRescheduleTimeSelector
      slots={slots}
      scheduleOptimization={scheduleOptimization}
      serviceId="service-1"
      serviceDurationMinutes={45}
      cleanupBlockMinutes={0}
      selectionMode="slot"
      onSelectionModeChange={() => {}}
      slotId=""
      onSlotIdChange={() => {}}
      startsAt=""
      onStartsAtChange={() => {}}
      manualDate=""
      onManualDateChange={() => {}}
      manualTime=""
      onManualTimeChange={() => {}}
      {...overrides}
    />,
  );
}

describe("admin time selector characterization", () => {
  test("create renders ordered available times, form-specific empty service copy, and slot error", () => {
    const html = renderCreate({ serviceId: "missing-service", errorSlot: "Vyberte dostupný termín." });

    assert.match(html, /C\. Termín/);
    assert.match(html, /Výběr ze slotů/);
    assert.match(html, /Nejprve vyberte službu/);
    assert.match(html, /Vyberte dostupný termín\./);
    assert.doesNotMatch(html, /Vybrat čas 09:00/);
  });

  test("create slot options retain order, accessible labels, and selected slot plus exact instant", () => {
    const html = renderCreate({ slotId: "slot-1", startsAt: "2027-01-18T08:00:00.000Z" });

    assert.ok(html.indexOf(">09:00</button>") < html.indexOf(">09:30</button>"));
    assert.match(html, /aria-label="Vybrat čas 09:00 – 09:45 dne pondělí 18\. ledna"/);
    assert.match(html, /border-\[var\(--color-accent\)\]\/45/);
  });

  test("create and reschedule expose the same ordered slot labels and values for equal service inputs", () => {
    const createHtml = renderCreate();
    const rescheduleHtml = renderReschedule();
    const getOptionLabels = (html: string) => Array.from(
      html.matchAll(/aria-label="(Vybrat čas[^"]+)"/g),
      ([, label]) => label,
    );

    assert.deepEqual(getOptionLabels(createHtml), getOptionLabels(rescheduleHtml));
    assert.deepEqual(getOptionLabels(createHtml), [
      "Vybrat čas 09:00 – 09:45 dne pondělí 18. ledna",
      "Vybrat čas 09:30 – 10:15 dne pondělí 18. ledna",
      "Vybrat čas 10:00 – 10:45 dne pondělí 18. ledna",
    ]);
  });

  test("create manual time keeps 30-minute input step and Prague override warning", () => {
    const html = renderCreate({
      selectionMode: "manual",
      manualDate: "2027-01-18",
      manualTime: "11:00",
      errorManualTime: "Zadejte platný čas.",
    });

    assert.match(html, /type="time" step="1800"/);
    assert.match(html, /Tento termín není ve veřejné dostupnosti/);
    assert.match(html, /Zadejte platný čas\./);
    assert.match(html, /Délka služby[\s\S]*45 min/);
  });

  test("reschedule preserves its copy, service duration, and manual override warning", () => {
    const html = renderReschedule({
      selectionMode: "manual",
      manualDate: "2027-01-18",
      manualTime: "11:00",
      errorManualDate: "Datum je povinné.",
    });

    assert.match(html, /3\. Nový termín/);
    assert.match(html, /Volné sloty/);
    assert.match(html, /Délka služby[\s\S]*45 min/);
    assert.match(html, /Tento čas není ve veřejné dostupnosti/);
    assert.match(html, /Datum je povinné\./);
    assert.match(html, /type="time" step="1800"/);
  });

  test("reschedule filters restricted slots and reports an empty availability state", () => {
    const restrictedSlots = slots.map((slot) => ({
      ...slot,
      serviceRestrictionMode: "SELECTED" as const,
      allowedServiceIds: ["other-service"],
    }));
    const html = renderReschedule({ slots: restrictedSlots });

    assert.match(html, /Pro tuto službu teď ve veřejných slotech nic nevyšlo/);
    assert.doesNotMatch(html, /Vybrat čas 09:00/);
  });
});
