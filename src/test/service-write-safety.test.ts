import assert from "node:assert/strict";
import test from "node:test";
import { requireServiceWriteTarget } from "../../scripts/service-write-safety.mjs";

test("servisní zápis vyžaduje povolený cíl a jeho přesné potvrzení", () => {
  const env = { DATABASE_URL: "postgresql://ppstudio_dev:synthetic@db.example.test:5432/ppstudio_dev?schema=public" };
  assert.equal(requireServiceWriteTarget(env, "db.example.test:5432/ppstudio_dev/public").database, "ppstudio_dev");
  assert.throws(() => requireServiceWriteTarget(env, undefined));
  assert.throws(() => requireServiceWriteTarget({ ...env, NODE_ENV: "production" }, "db.example.test:5432/ppstudio_dev/public"));
  assert.throws(() => requireServiceWriteTarget({ DATABASE_URL: "postgresql://ppstudio_app:synthetic@localhost:5432/ppstudio" }, "localhost:5432/ppstudio/public"));
});
