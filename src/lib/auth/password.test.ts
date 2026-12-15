import assert from "node:assert/strict";
import test from "node:test";

import { isUsablePasswordHash } from "./password";

test("usable password hash odpovídá formátu vytvářenému autentizací", () => {
  assert.equal(
    isUsablePasswordHash(`scrypt$64$${"a".repeat(32)}$${"b".repeat(128)}`),
    true,
  );
  assert.equal(isUsablePasswordHash(null), false);
  assert.equal(isUsablePasswordHash(""), false);
  assert.equal(isUsablePasswordHash("scrypt$64$invalid$invalid"), false);
  assert.equal(
    isUsablePasswordHash(`scrypt$32$${"a".repeat(32)}$${"b".repeat(64)}`),
    false,
  );
});
