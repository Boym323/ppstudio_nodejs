import assert from "node:assert/strict";
import test from "node:test";

import { isPublicBookingOperationKey, resolvePublicBookingIdempotency } from "./idempotency";

test("veřejný booking otisk je stabilní, vázaný na operation key a neobsahuje původní payload", () => {
  const key = "4b4d5317-6a71-47bc-a7db-d12409d4ef63";
  const payload = { email: "synthetic@example.test", voucherCode: "SYNTHETIC-CODE" };
  const first = resolvePublicBookingIdempotency(key, payload);
  const repeat = resolvePublicBookingIdempotency(key, payload);
  const otherKey = resolvePublicBookingIdempotency("f9e19d73-aee3-4f2c-9e45-cb9049dca123", payload);

  assert.ok(first);
  assert.deepEqual(repeat, first);
  assert.notEqual(otherKey?.requestFingerprint, first.requestFingerprint);
  assert.doesNotMatch(JSON.stringify(first), /synthetic@example|SYNTHETIC-CODE/);
  assert.equal(resolvePublicBookingIdempotency("not-a-uuid", payload), null);
});

test("operation key přijímá pouze UUIDv4", () => {
  assert.equal(isPublicBookingOperationKey("4b4d5317-6a71-47bc-a7db-d12409d4ef63"), true);
  assert.equal(isPublicBookingOperationKey("4b4d5317-6a71-17bc-a7db-d12409d4ef63"), false);
  assert.equal(isPublicBookingOperationKey("4b4d5317-6a71-47bc-c7db-d12409d4ef63"), false);
});
