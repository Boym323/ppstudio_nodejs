import assert from "node:assert/strict";
import test from "node:test";
import { assertConnectedE2eDatabase, effectiveMemoryBytes, isLoopbackAddress, normalizeAddress, parseSafeDatabaseUrl } from "./e2e-safety.mjs";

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

test("sjednotí localhost, IPv4 a IPv6 loopback a odmítne vzdálené adresy", () => {
  for (const address of ["localhost", "127.0.0.1", "::1", "[::1]", "::1/128", "::ffff:127.0.0.1"]) assert.equal(isLoopbackAddress(address), true, address);
  for (const address of ["192.168.1.55", "2001:db8::1", "localhost.example"]) assert.equal(isLoopbackAddress(address), false, address);
  assert.equal(normalizeAddress("[::1]"), "::1");
});

test("před operací odmítne skutečný hostitel, port i název DB mimo konfiguraci", () => {
  const configured = parseSafeDatabaseUrl(valid, "DB");
  const actual = { database: "ppstudio_e2e_test", serverAddress: "127.0.0.1/32", serverPort: 5432, systemIdentifier: "1234", owner: "e2e", currentUser: "e2e", canConnect: true, canCreate: true };
  assert.doesNotThrow(() => assertConnectedE2eDatabase({ configured, actual, expectedDatabase: actual.database, expectedSystemIdentifier: "1234", expectedOwner: "e2e", label: "E2E" }));
  assert.doesNotThrow(() => assertConnectedE2eDatabase({ configured: parseSafeDatabaseUrl("postgresql://e2e:secret@[::1]:5432/ppstudio_e2e_test?schema=public", "DB"), actual: { ...actual, serverAddress: "::1/128" }, expectedDatabase: actual.database, expectedSystemIdentifier: "1234", expectedOwner: "e2e", label: "E2E" }));
  for (const override of [
    { database: "ppstudio", serverAddress: "127.0.0.1", serverPort: 5432 },
    { ...actual, serverAddress: "192.168.1.55" },
    { ...actual, serverPort: 5433 },
    { ...actual, systemIdentifier: "different-instance" },
    { ...actual, owner: "unexpected-owner" },
    { ...actual, canCreate: false },
    { ...actual, canConnect: false },
    { ...actual, currentUser: "unexpected-role" },
  ]) assert.throws(() => assertConnectedE2eDatabase({ configured, actual: override, expectedDatabase: "ppstudio_e2e_test", expectedSystemIdentifier: "1234", expectedOwner: "e2e", label: "E2E" }));
});

test("paměť respektuje omezený cgroup v2 a v1 limit", () => {
  assert.equal(effectiveMemoryBytes({ physicalBytes: 16 * 1024 ** 3, cgroupMax: String(3 * 1024 ** 3) }), 3 * 1024 ** 3);
  assert.equal(effectiveMemoryBytes({ physicalBytes: 16 * 1024 ** 3, cgroupV1Limit: String(2 * 1024 ** 3) }), 2 * 1024 ** 3);
});

test("neomezená cgroup paměť používá fyzickou paměť", () => {
  assert.equal(effectiveMemoryBytes({ physicalBytes: 8 * 1024 ** 3, cgroupMax: "max" }), 8 * 1024 ** 3);
  assert.equal(effectiveMemoryBytes({ physicalBytes: 8 * 1024 ** 3, cgroupMax: String(2 ** 62) }), 8 * 1024 ** 3);
});
