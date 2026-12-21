import assert from "node:assert/strict";
import test from "node:test";

import { classifyMigrationHistory } from "./check-migration-history.mjs";

const rollback = (migration_name, rolled_back_at = "2026-04-19T10:00:00Z") => ({
  migration_name,
  rolled_back_at: new Date(rolled_back_at),
});

test("čistá historie nemá rollbacky", () => {
  assert.deepEqual(classifyMigrationHistory([], []), { resolved: [], unresolved: [] });
});

test("rollback s pozdějším úspěšným záznamem je vyřešený", () => {
  const history = classifyMigrationHistory(
    [rollback("migration_a")],
    [{ migration_name: "migration_a", finished_at: new Date("2026-04-19T11:00:00Z") }],
  );
  assert.equal(history.resolved.length, 1);
  assert.equal(history.unresolved.length, 0);
});

test("rollback bez následného úspěchu zůstává varováním", () => {
  const history = classifyMigrationHistory(
    [rollback("migration_a")],
    [{ migration_name: "migration_a", finished_at: new Date("2026-04-19T09:00:00Z") }],
  );
  assert.equal(history.resolved.length, 0);
  assert.equal(history.unresolved[0].migration_name, "migration_a");
});

test("otevřená migrace zůstává blokována kontrolou SQL", async () => {
  const source = await import("node:fs/promises").then(({ readFile }) => readFile(new URL("./check-migration-history.mjs", import.meta.url), "utf8"));
  assert.match(source, /finished_at IS NULL\s+AND rolled_back_at IS NULL/);
});
