import assert from "node:assert/strict";
import test from "node:test";

import { getSafeErrorLogFields } from "./safe-error";

test("server error fields redact token URLs, voucher codes and email addresses", () => {
  const error = new Error("Synthetic diagnostic");
  error.stack = [
    "Error: Synthetic diagnostic",
    "    at handler (https://example.test/admin/pozvanka/secret-token?token=raw-token&email=person@example.test&phone=+420123456789)",
    "    at user (file:///tmp/person@example.test.js)",
    "    at voucher (PP-1234-ABCDEF)",
  ].join("\n");

  const fields = getSafeErrorLogFields(error);

  assert.equal(fields.errorType, "Error");
  assert.equal(fields.stack?.includes("secret-token"), false);
  assert.equal(fields.stack?.includes("raw-token"), false);
  assert.equal(fields.stack?.includes("person@example.test"), false);
  assert.equal(fields.stack?.includes("+420123456789"), false);
  assert.equal(fields.stack?.includes("PP-1234-ABCDEF"), false);
  assert.equal(fields.stack?.includes("person@example.test"), false);
  assert.match(fields.stack ?? "", /\[redacted\]/);
  assert.match(fields.stack ?? "", /\[email-redacted\]/);
  assert.match(fields.stack ?? "", /\[voucher-redacted\]/);
});
