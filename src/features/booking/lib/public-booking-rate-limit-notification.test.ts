import assert from "node:assert/strict";
import test from "node:test";

import { selectPublicBookingRateLimitNotificationSource } from "./public-booking-rate-limit-notification";

test("e-mailový limiter dostane přednost před dostupným ipAddress", () => {
  assert.deepEqual(
    selectPublicBookingRateLimitNotificationSource({
      ipRateLimitAllowed: true,
      ipAddress: "198.51.100.10",
      emailAddress: "synthetic@example.test",
    }),
    {
      sourceKey: "synthetic@example.test",
      sourceKind: "email",
    },
  );
});

test("při překročení IP limitu zůstává prioritou ipAddress", () => {
  assert.deepEqual(
    selectPublicBookingRateLimitNotificationSource({
      ipRateLimitAllowed: false,
      ipAddress: "198.51.100.10",
      emailAddress: "synthetic@example.test",
    }),
    {
      sourceKey: "198.51.100.10",
      sourceKind: "ip",
    },
  );
});
