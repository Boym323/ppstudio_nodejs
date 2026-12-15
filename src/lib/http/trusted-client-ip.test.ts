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
  const originalNodeEnv = process.env.NODE_ENV;
  const originalOverride = process.env.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP;
  t.after(() => {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalOverride === undefined) delete process.env.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP;
    else process.env.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP = originalOverride;
  });
  const { shouldRequireTrustedClientIp } = await import("./trusted-client-ip");

  process.env.NODE_ENV = "production";
  delete process.env.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP;
  assert.equal(shouldRequireTrustedClientIp(), true);
  process.env.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP = "false";
  assert.equal(shouldRequireTrustedClientIp(), false);
  process.env.NODE_ENV = "test";
  delete process.env.RATE_LIMIT_REQUIRE_TRUSTED_CLIENT_IP;
  assert.equal(shouldRequireTrustedClientIp(), false);
});
