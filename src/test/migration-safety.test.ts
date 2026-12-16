import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

const migrationNames = [
  "20261215120000_admin_session_revocation",
  "20261215120000_payment_and_redemption_invariants",
  "20261215123000_voucher_issue_idempotency",
  "20261215140000_site_settings_snapshot_revision",
  "20261215150000_email_delivery_snapshot",
  "20261215152000_email_worker_recovery",
];

test("všechny nové PostgreSQL migrace jsou atomické", async () => {
  for (const migrationName of migrationNames) {
    const sql = await readFile(join(process.cwd(), "prisma/migrations", migrationName, "migration.sql"), "utf8");
    assert.match(sql, /^\s*BEGIN\s*;/i, `${migrationName} musí začít transakcí`);
    assert.match(sql, /COMMIT\s*;\s*$/i, `${migrationName} musí transakci dokončit`);
  }
});

test("migrace doručování odstaví předchozí pending pokusy bez bezpečného ACK času", async () => {
  const sql = await readFile(join(
    process.cwd(),
    "prisma/migrations/20261215150000_email_delivery_snapshot/migration.sql",
  ), "utf8");

  assert.match(sql, /UPDATE\s+"EmailLog"[\s\S]*?SET\s+"status"\s*=\s*'FAILED'/i);
  assert.match(sql, /WHERE\s+"status"\s*=\s*'PENDING'\s+AND\s+"attemptCount"\s*>\s*0/i);
  assert.doesNotMatch(sql, /DELETE\s+FROM\s+"EmailLog"/i);
});
