import assert from "node:assert/strict";
import test from "node:test";

import { isSafeAnalyticsContext } from "./tracking-boundary";

test("blokuje citlivé stránky a query parametry už před inicializací SDK", () => {
  assert.equal(isSafeAnalyticsContext("/vouchery/overeni"), false);
  assert.equal(isSafeAnalyticsContext("/rezervace", new URLSearchParams("voucher=SYNTHETIC-VOUCHER")), false);
  assert.equal(isSafeAnalyticsContext("/rezervace", new URLSearchParams("source=voucher&service=pece")), true);
  assert.equal(isSafeAnalyticsContext("/rezervace/sprava/synthetic-token"), false);
  assert.equal(isSafeAnalyticsContext("/sluzby/lash-lifting"), true);
});
