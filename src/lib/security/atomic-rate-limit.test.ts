import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/ppstudio_test";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-characters";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";

test("rate limit odmítne citlivou operaci bez důvěryhodného fingerprintu", async (t) => {
  const diagnostics: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { diagnostics.push(args); });
  const { consumeAtomicRateLimit } = await import("./atomic-rate-limit");

  const result = await consumeAtomicRateLimit({
    scope: "synthetic-required-fingerprint",
    limit: 3,
    windowMs: 60_000,
    requireFingerprint: true,
  });

  assert.deepEqual(result, { allowed: false, attempts: 0, failure: "fingerprint-unavailable" });
  assert.equal(diagnostics.length, 1);
  assert.deepEqual(diagnostics[0], [
    "Rate limit requires a trusted client fingerprint.",
    { scope: "synthetic-required-fingerprint" },
  ]);
});

test("rate limit zachová dosavadní best-effort chování tam, kde fingerprint není povinný", async () => {
  const { consumeAtomicRateLimit } = await import("./atomic-rate-limit");

  assert.deepEqual(
    await consumeAtomicRateLimit({ scope: "synthetic-optional-fingerprint", limit: 3, windowMs: 60_000 }),
    { allowed: true, attempts: 0 },
  );
});
