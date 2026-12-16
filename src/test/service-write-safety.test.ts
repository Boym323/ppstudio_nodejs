import assert from "node:assert/strict";
import test from "node:test";

import { requireServiceWriteTarget } from "../../scripts/service-write-safety.mjs";

test("servisní zápis vyžaduje přesné potvrzení DEV cíle", () => {
  const env = { DATABASE_URL: "postgresql://ppstudio_dev:synthetic@db.internal:5432/ppstudio_dev?schema=public" };
  assert.equal(
    requireServiceWriteTarget(env, "db.internal:5432/ppstudio_dev/public").database,
    "ppstudio_dev",
  );
  assert.throws(() => requireServiceWriteTarget(env, "localhost:5432/ppstudio_dev/public"));
  assert.throws(() => requireServiceWriteTarget({ ...env, NODE_ENV: "production" }, "db.internal:5432/ppstudio_dev/public"));
});

test("servisní zápis povolí jen izolovanou lokální testovací databázi", () => {
  const env = { DATABASE_URL: "postgresql://tester:synthetic@127.0.0.1:5432/ppstudio_test?schema=public" };
  assert.equal(
    requireServiceWriteTarget(env, "127.0.0.1:5432/ppstudio_test/public").database,
    "ppstudio_test",
  );
  assert.throws(() => requireServiceWriteTarget(
    { ...env, DATABASE_URL: env.DATABASE_URL.replace("ppstudio_test", "ppstudio") },
    "127.0.0.1:5432/ppstudio/public",
  ));
});
