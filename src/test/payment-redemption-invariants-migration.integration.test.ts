import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";

import { assertTestDatabaseIdentity } from "./test-database-safety.mjs";

const dbTest = process.env.RUN_DB_INTEGRATION_TESTS === "1" ? test : test.skip;

function hasPgCode(error: unknown, code: string) {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

dbTest("financial and redemption invariant migration rejects bad history unchanged and accepts legacy-safe rows", { timeout: 30_000 }, async () => {
  await assertTestDatabaseIdentity(process.env);

  const migrationSql = await readFile(
    new URL("../../prisma/migrations/20261215120000_payment_and_redemption_invariants/migration.sql", import.meta.url),
    "utf8",
  );
  const schema = `migration_invariants_${randomUUID().replaceAll("-", "")}`;
  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, query_timeout: 5000 });
  let createdSchema = false;

  try {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    createdSchema = true;
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(`
      CREATE TYPE "VoucherType" AS ENUM ('VALUE', 'SERVICE');
      CREATE TABLE "BookingPayment" ("amountCzk" INTEGER NOT NULL);
      CREATE TABLE "Voucher" (
        "type" "VoucherType" NOT NULL,
        "originalValueCzk" INTEGER,
        "remainingValueCzk" INTEGER
      );
      CREATE TABLE "VoucherRedemption" ("amountCzk" INTEGER, "bookingId" TEXT);
      INSERT INTO "BookingPayment" ("amountCzk") VALUES (500);
      INSERT INTO "Voucher" ("type", "originalValueCzk", "remainingValueCzk")
        VALUES ('VALUE', 1000, 400), ('SERVICE', 1400, NULL);
      INSERT INTO "VoucherRedemption" ("amountCzk", "bookingId")
        VALUES (200, 'booking-a'), (NULL, NULL);
    `);

    const failedPreflights = [
      {
        insert: `INSERT INTO "BookingPayment" ("amountCzk") VALUES (0)`,
        cleanup: `DELETE FROM "BookingPayment" WHERE "amountCzk" = 0`,
        preserved: `SELECT count(*)::int AS count FROM "BookingPayment" WHERE "amountCzk" = 0`,
        error: "BookingPayment positive amount constraint: historical invalid rows exist",
      },
      {
        insert: `INSERT INTO "Voucher" ("type", "originalValueCzk", "remainingValueCzk") VALUES ('VALUE', 100, 101)`,
        cleanup: `DELETE FROM "Voucher" WHERE "type" = 'VALUE' AND "originalValueCzk" = 100 AND "remainingValueCzk" = 101`,
        preserved: `SELECT count(*)::int AS count FROM "Voucher" WHERE "type" = 'VALUE' AND "originalValueCzk" = 100 AND "remainingValueCzk" = 101`,
        error: "Voucher value consistency constraint: historical invalid rows exist",
      },
      {
        insert: `INSERT INTO "VoucherRedemption" ("amountCzk", "bookingId") VALUES (0, 'booking-invalid-amount')`,
        cleanup: `DELETE FROM "VoucherRedemption" WHERE "amountCzk" = 0 AND "bookingId" = 'booking-invalid-amount'`,
        preserved: `SELECT count(*)::int AS count FROM "VoucherRedemption" WHERE "amountCzk" = 0 AND "bookingId" = 'booking-invalid-amount'`,
        error: "VoucherRedemption positive amount constraint: historical invalid rows exist",
      },
      {
        insert: `INSERT INTO "VoucherRedemption" ("amountCzk", "bookingId") VALUES (300, 'booking-a')`,
        cleanup: `DELETE FROM "VoucherRedemption" WHERE "amountCzk" = 300 AND "bookingId" = 'booking-a'`,
        preserved: `SELECT count(*)::int AS count FROM "VoucherRedemption" WHERE "amountCzk" = 300 AND "bookingId" = 'booking-a'`,
        error: "VoucherRedemption booking uniqueness constraint: historical duplicate bookings exist",
      },
    ];

    for (const preflight of failedPreflights) {
      await client.query(preflight.insert);
      await client.query("BEGIN");
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await assert.rejects(() => client.query(migrationSql), (error: unknown) =>
        error instanceof Error && error.message.includes(preflight.error));
      await client.query("ROLLBACK");

      const historicalRow = await client.query(preflight.preserved);
      assert.equal(historicalRow.rows[0]?.count, 1, "migrační preflight nesmí opravovat ani mazat historické řádky");
      const fingerprintColumn = await client.query(`
        SELECT count(*)::int AS count FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'BookingPayment' AND column_name = 'createRequestFingerprint'
      `, [schema]);
      assert.equal(fingerprintColumn.rows[0]?.count, 0, "při odmítnutí historie se nesmějí vytvořit částečné změny schématu");

      await client.query(preflight.cleanup);
    }

    await client.query("BEGIN");
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query(migrationSql);
    await client.query("COMMIT");

    const checks = await client.query(`
      SELECT conname FROM pg_constraint
      WHERE connamespace = $1::regnamespace
        AND conname IN (
          'BookingPayment_amountCzk_positive_check',
          'Voucher_value_balance_check',
          'VoucherRedemption_amountCzk_positive_check'
        )
    `, [schema]);
    assert.equal(checks.rowCount, 3);
    const uniqueBookingIndex = await client.query(`
      SELECT count(*)::int AS count FROM pg_indexes
      WHERE schemaname = $1 AND indexname = 'VoucherRedemption_bookingId_not_null_key'
    `, [schema]);
    assert.equal(uniqueBookingIndex.rows[0]?.count, 1);

    await assert.rejects(() => client.query(`INSERT INTO "BookingPayment" ("amountCzk") VALUES (0)`), (error: unknown) => hasPgCode(error, "23514"));
    await assert.rejects(() => client.query(`INSERT INTO "Voucher" ("type", "originalValueCzk", "remainingValueCzk") VALUES ('VALUE', 100, 101)`), (error: unknown) => hasPgCode(error, "23514"));
    await assert.rejects(() => client.query(`INSERT INTO "VoucherRedemption" ("amountCzk", "bookingId") VALUES (0, 'booking-b')`), (error: unknown) => hasPgCode(error, "23514"));
    await assert.rejects(() => client.query(`INSERT INTO "VoucherRedemption" ("amountCzk", "bookingId") VALUES (300, 'booking-a')`), (error: unknown) => hasPgCode(error, "23505"));

    await client.query(`INSERT INTO "VoucherRedemption" ("amountCzk", "bookingId") VALUES (300, 'booking-b')`);
    await client.query(`INSERT INTO "VoucherRedemption" ("amountCzk", "bookingId") VALUES (NULL, NULL)`);
    const legacySafeRows = await client.query(`
      SELECT
        (SELECT "remainingValueCzk" FROM "Voucher" WHERE "type" = 'VALUE') AS partial_value,
        (SELECT count(*)::int FROM "Voucher" WHERE "type" = 'SERVICE' AND "remainingValueCzk" IS NULL) AS service_vouchers,
        (SELECT count(*)::int FROM "VoucherRedemption" WHERE "bookingId" IS NULL) AS unlinked_redemptions
    `);
    assert.equal(legacySafeRows.rows[0]?.partial_value, 400);
    assert.equal(legacySafeRows.rows[0]?.service_vouchers, 1);
    assert.equal(legacySafeRows.rows[0]?.unlinked_redemptions, 2);
  } finally {
    if (createdSchema) {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    }
    await client.end();
  }
});
