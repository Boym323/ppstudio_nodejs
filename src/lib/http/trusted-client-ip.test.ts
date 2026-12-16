import assert from "node:assert/strict";
import test from "node:test";

import { getTrustedClientIp } from "./trusted-client-ip";

test("trusted client IP přijímá jen validní samostatné X-Real-IP", () => {
  assert.equal(getTrustedClientIp(new Headers({ "x-real-ip": "203.0.113.5" })), "203.0.113.5");
  assert.equal(getTrustedClientIp(new Headers({ "x-real-ip": "2001:db8::1" })), "2001:db8::1");
  assert.equal(getTrustedClientIp(new Headers({ "x-real-ip": "2001:0db8:0:0:0:0:0:1" })), "2001:db8::1");
  assert.equal(getTrustedClientIp(new Headers({ "x-real-ip": "203.0.113.5, 198.51.100.7" })), undefined);
  assert.equal(getTrustedClientIp(new Headers({ "x-real-ip": "not-an-ip" })), undefined);
});

test("trusted client IP nikdy nepřebírá X-Forwarded-For", () => {
  assert.equal(
    getTrustedClientIp(new Headers({ "x-forwarded-for": "203.0.113.5, 198.51.100.7" })),
    undefined,
  );
});

test("povinná klientská identita je výchozí pouze v produkci", async (t) => {
  const mutableEnv = process.env as Record<string, string | undefined>;
  const originalNodeEnv = mutableEnv.NODE_ENV;
  const originalCi = mutableEnv.CI;
  const originalOverride = mutableEnv.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP;
  t.after(() => {
    if (originalNodeEnv === undefined) delete mutableEnv.NODE_ENV;
    else mutableEnv.NODE_ENV = originalNodeEnv;
    if (originalCi === undefined) delete mutableEnv.CI;
    else mutableEnv.CI = originalCi;
    if (originalOverride === undefined) delete mutableEnv.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP;
    else mutableEnv.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP = originalOverride;
  });
  const { shouldRequireTrustedClientIp } = await import("./trusted-client-ip");

  mutableEnv.NODE_ENV = "production";
  delete mutableEnv.CI;
  mutableEnv.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP = "false";
  assert.equal(shouldRequireTrustedClientIp(), true);
  mutableEnv.CI = "true";
  assert.equal(shouldRequireTrustedClientIp(), false);
  mutableEnv.CI = "false";
  assert.equal(shouldRequireTrustedClientIp(), true);
  delete mutableEnv.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP;
  delete mutableEnv.CI;
  assert.equal(shouldRequireTrustedClientIp(), true);
  mutableEnv.NODE_ENV = "test";
  assert.equal(shouldRequireTrustedClientIp(), false);
});
