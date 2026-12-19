import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { planBookingSlotFragmentation } from "./booking-slot-fragmentation";

const start = new Date("2026-03-29T00:30:00.000Z");
const end = new Date("2026-03-29T02:30:00.000Z");

describe("planBookingSlotFragmentation", () => {
  test("returns no fragments for exact fit or non-editable capacity", () => {
    assert.deepEqual(planBookingSlotFragmentation({ startsAt: start, endsAt: end, capacity: 1 }, start, end, 1), {
      shouldSplit: false,
      fragments: [],
    });
    assert.deepEqual(planBookingSlotFragmentation({ startsAt: start, endsAt: end, capacity: 2 }, new Date(start.getTime() + 1), end, 1), {
      shouldSplit: false,
      fragments: [],
    });
  });

  test("plans both remainder intervals and retains the original Date values", () => {
    const requestedStart = new Date(start.getTime() + 15 * 60_000);
    const requestedEnd = new Date(end.getTime() - 15 * 60_000);

    assert.deepEqual(planBookingSlotFragmentation({ startsAt: start, endsAt: end, capacity: 1 }, requestedStart, requestedEnd, 1), {
      shouldSplit: true,
      fragments: [
        { startsAt: start, endsAt: requestedStart },
        { startsAt: requestedEnd, endsAt: end },
      ],
    });
  });

  test("plans only the non-empty remainder at either boundary", () => {
    assert.deepEqual(planBookingSlotFragmentation({ startsAt: start, endsAt: end, capacity: 1 }, start, new Date(end.getTime() - 1), 1).fragments, [
      { startsAt: new Date(end.getTime() - 1), endsAt: end },
    ]);
    assert.deepEqual(planBookingSlotFragmentation({ startsAt: start, endsAt: end, capacity: 1 }, new Date(start.getTime() + 1), end, 1).fragments, [
      { startsAt: start, endsAt: new Date(start.getTime() + 1) },
    ]);
  });

  test("preserves existing behavior for zero, negative, and out-of-slot intervals", () => {
    const slot = { startsAt: start, endsAt: end, capacity: 1 };
    assert.equal(planBookingSlotFragmentation(slot, start, start, 1).shouldSplit, true);
    assert.equal(planBookingSlotFragmentation(slot, end, start, 1).shouldSplit, true);
    assert.deepEqual(planBookingSlotFragmentation(slot, new Date(start.getTime() - 1), new Date(end.getTime() + 1), 1).fragments, []);
  });
});
