import assert from "node:assert/strict";
import test from "node:test";
import { assertConnectedE2eDatabase, effectiveMemoryBytes, parseSafeDatabaseUrl } from "./e2e-safety.mjs";

const valid = "postgresql://e2e:secret@127.0.0.1:5432/ppstudio_e2e_test?schema=public";

test("povolí jen jednoznačnou loopback testovací databázi", () => {
  assert.equal(parseSafeDatabaseUrl(valid, "DB").database, "ppstudio_e2e_test");
  for (const url of [
    "postgresql://e2e:secret@db.example:5432/ppstudio_e2e_test",
    "postgresql://e2e:secret@127.0.0.1:5432/ppstudio_dev",
    "postgresql://e2e:secret@127.0.0.1:5432/ppstudio_test?schema=public&schema=other",
    "postgresql://e2e:secret@127.0.0.1:5432/ppstudio_e2e_test?host=prod.example",
    "not-a-url",
  ]) assert.throws(() => parseSafeDatabaseUrl(url, "DB"));
});

test("před operací odmítne skutečný hostitel, port i název DB mimo konfiguraci", () => {
  const configured = parseSafeDatabaseUrl(valid, "DB");
  const actual = { database: "ppstudio_e2e_test", serverAddress: "127.0.0.1/32", serverPort: 5432 };
  assert.doesNotThrow(() => assertConnectedE2eDatabase({ configured, actual, expectedDatabase: actual.database, label: "E2E" }));
  for (const override of [
    { database: "ppstudio", serverAddress: "127.0.0.1", serverPort: 5432 },
    { ...actual, serverAddress: "192.168.1.55" },
    { ...actual, serverPort: 5433 },
  ]) assert.throws(() => assertConnectedE2eDatabase({ configured, actual: override, expectedDatabase: "ppstudio_e2e_test", label: "E2E" }));
});

test("paměť respektuje omezený cgroup v2 a v1 limit", () => {
  assert.equal(effectiveMemoryBytes({ physicalBytes: 16 * 1024 ** 3, cgroupMax: String(3 * 1024 ** 3) }), 3 * 1024 ** 3);
  assert.equal(effectiveMemoryBytes({ physicalBytes: 16 * 1024 ** 3, cgroupV1Limit: String(2 * 1024 ** 3) }), 2 * 1024 ** 3);
});

test("neomezená cgroup paměť používá fyzickou paměť", () => {
  assert.equal(effectiveMemoryBytes({ physicalBytes: 8 * 1024 ** 3, cgroupMax: "max" }), 8 * 1024 ** 3);
  assert.equal(effectiveMemoryBytes({ physicalBytes: 8 * 1024 ** 3, cgroupMax: String(2 ** 62) }), 8 * 1024 ** 3);
});
