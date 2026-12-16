import assert from "node:assert/strict";
import test from "node:test";

import { requireSafeTestDatabase, requireSafeTestTransport } from "./test-database-safety.mjs";

const local = "postgresql://tester:synthetic@127.0.0.1:5432/ppstudio_test?schema=public";
const ci = { CI: "true", GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "Boym323/ppstudio_nodejs" };

test("DB testy povolí jen izolovanou lokální DB nebo přesný CI cíl", () => {
  assert.equal(requireSafeTestDatabase({ DATABASE_URL: local }).database, "ppstudio_test");
  for (const host of ["127.0.0.1", "postgres"]) {
    assert.equal(requireSafeTestDatabase({ ...ci, DATABASE_URL: `postgresql://postgres:synthetic@${host}:5432/ppstudio?schema=public` }).database, "ppstudio");
  }
  for (const env of [
    {},
    { DATABASE_URL: local, NODE_ENV: "production" },
    { DATABASE_URL: local.replace("ppstudio_test", "ppstudio") },
    { DATABASE_URL: local.replace("ppstudio_test", "ppstudio_dev") },
    { DATABASE_URL: local.replace("ppstudio_test", "production_test") },
    { DATABASE_URL: local.replace("127.0.0.1", "db.example.test") },
    { DATABASE_URL: local.replace("public", "private") },
    { DATABASE_URL: local + "&options=-c%20search_path=private" },
    { CI: "true", DATABASE_URL: "postgresql://postgres:synthetic@127.0.0.1:5432/ppstudio?schema=public" },
    { ...ci, GITHUB_REPOSITORY: "other/fork", DATABASE_URL: "postgresql://postgres:synthetic@postgres:5432/ppstudio?schema=public" },
    { ...ci, DATABASE_URL: "postgresql://postgres:synthetic@db.example.test:5432/ppstudio?schema=public" },
    { ...ci, DATABASE_URL: "postgresql://postgres:synthetic@postgres:5432/ppstudio?schema=private" },
  ]) assert.throws(() => requireSafeTestDatabase(env));
});

test("DB testy nepoužijí skutečný e-mailový transport", () => {
  assert.doesNotThrow(() => requireSafeTestTransport({ EMAIL_DELIVERY_MODE: "log" }));
  assert.throws(() => requireSafeTestTransport({ EMAIL_DELIVERY_MODE: "background" }));
  assert.throws(() => requireSafeTestTransport({ ...ci, EMAIL_DELIVERY_MODE: "background", EMAIL_TRANSPORT: "resend" }));
});
