import { withUtcPostgresTimezone } from "../src/lib/postgres-utc.ts";
import "dotenv/config";
import { Client } from "pg";
import { assertTestDatabaseIdentity } from "../src/test/test-database-safety.mjs";

function parseArgs(argv) {
  const valueAfter = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? undefined : argv[index + 1];
  };
  let expectedCounts;
  try {
    expectedCounts = JSON.parse(valueAfter("--expect-counts") ?? "null");
  } catch {
    expectedCounts = undefined;
  }
  return {
    dryRun: argv.includes("--dry-run"),
    confirm: argv.includes("--confirm"),
    testDatabase: valueAfter("--test-database"),
    expectedCounts,
  };
}

function exitWithError(message, details) {
  console.error(message);

  if (details) {
    console.error(details);
  }

  process.exit(1);
}

function formatCount(label, value) {
  return `- ${label}: ${value}`;
}

async function loadCounts(client) {
  const counts = await client.query(`
    SELECT
      (SELECT COUNT(*)::int FROM "Booking") AS bookings,
      (SELECT COUNT(*)::int FROM "BookingPayment") AS booking_payments,
      (SELECT COUNT(*)::int FROM "VoucherRedemption") AS all_voucher_redemptions,
      (SELECT COUNT(*)::int FROM "VoucherRedemption" WHERE "bookingId" IS NOT NULL) AS voucher_redemptions,
      (SELECT COUNT(*)::int FROM "VoucherRedemption" WHERE "bookingId" IS NULL) AS orphan_voucher_redemptions,
      (SELECT COUNT(*)::int FROM "AvailabilitySlot") AS availability_slots,
      (SELECT COUNT(*)::int FROM "AvailabilitySlotService") AS availability_slot_services,
      (SELECT COUNT(*)::int FROM "BookingActionToken") AS booking_action_tokens,
      (SELECT COUNT(*)::int FROM "BookingStatusHistory") AS booking_status_history,
      (SELECT COUNT(*)::int FROM "BookingRescheduleLog") AS booking_reschedule_logs,
      (SELECT COUNT(*)::int FROM "EmailLog"
        WHERE "bookingId" IS NOT NULL
           OR "clientId" IS NOT NULL
           OR "actionTokenId" IS NOT NULL) AS related_email_logs,
      (SELECT COUNT(*)::int FROM "BookingSubmissionLog"
        WHERE "bookingId" IS NOT NULL
           OR "clientId" IS NOT NULL
           OR "slotId" IS NOT NULL) AS related_submission_logs,
      (SELECT COUNT(*)::int FROM "Client"
        WHERE NOT EXISTS (
          SELECT 1
          FROM "Booking" b
          WHERE b."clientId" = "Client"."id"
        )) AS orphan_clients,
      (SELECT COUNT(*)::int FROM "AvailabilityAuditEvent") AS availability_audit_events,
      (SELECT COUNT(*)::int FROM "AvailabilityOperation") AS availability_operations
  `);

  return counts.rows[0];
}

function verifyExpectedCounts(actual, expectedCounts) {
  if (
    Object.keys(actual).length !== Object.keys(expectedCounts).length ||
    Object.entries(actual).some(([key, value]) => expectedCounts[key] !== value)
  ) {
    throw new Error(`Odmítnuto: skutečné počty neodpovídají --expect-counts. Skutečnost: ${JSON.stringify(actual)}`);
  }
}

async function deleteBookingData(client, expectedCounts) {
  await client.query("BEGIN");

  try {
    await client.query(`
      LOCK TABLE
        "AvailabilitySlot",
        "AvailabilitySlotService",
        "Booking",
        "BookingPayment",
        "VoucherRedemption",
        "AvailabilityAuditEvent",
        "AvailabilityOperation",
        "BookingActionToken",
        "BookingRescheduleLog",
        "BookingStatusHistory",
        "BookingSubmissionLog",
        "Client",
        "EmailLog"
      IN SHARE ROW EXCLUSIVE MODE
    `);

    const counts = await loadCounts(client);
    const actual = {
      bookings: counts.bookings,
      booking_payments: counts.booking_payments,
      all_voucher_redemptions: counts.all_voucher_redemptions,
      voucher_redemptions: counts.voucher_redemptions,
      orphan_voucher_redemptions: counts.orphan_voucher_redemptions,
      availability_slots: counts.availability_slots,
      availability_slot_services: counts.availability_slot_services,
      booking_action_tokens: counts.booking_action_tokens,
      booking_status_history: counts.booking_status_history,
      booking_reschedule_logs: counts.booking_reschedule_logs,
      related_email_logs: counts.related_email_logs,
      related_submission_logs: counts.related_submission_logs,
      orphan_clients: counts.orphan_clients,
      availability_audit_events: counts.availability_audit_events,
      availability_operations: counts.availability_operations,
    };
    verifyExpectedCounts(actual, expectedCounts);
    if (counts.voucher_redemptions > 0) throw new Error("Reset odmítnut: existuje navázané voucherové čerpání; zůstatek ani historii nelze bezpečně obnovit tímto skriptem.");

    const deleted = {};

    deleted.bookingRescheduleLogs = (
      await client.query('DELETE FROM "BookingRescheduleLog"')
    ).rowCount;
    deleted.bookingStatusHistory = (
      await client.query('DELETE FROM "BookingStatusHistory"')
    ).rowCount;
    deleted.bookingActionTokens = (
      await client.query('DELETE FROM "BookingActionToken"')
    ).rowCount;
    deleted.relatedEmailLogs = (
      await client.query(`
        DELETE FROM "EmailLog"
        WHERE "bookingId" IS NOT NULL
           OR "clientId" IS NOT NULL
           OR "actionTokenId" IS NOT NULL
      `)
    ).rowCount;
    deleted.relatedSubmissionLogs = (
      await client.query(`
        DELETE FROM "BookingSubmissionLog"
        WHERE "bookingId" IS NOT NULL
           OR "clientId" IS NOT NULL
           OR "slotId" IS NOT NULL
      `)
    ).rowCount;
    deleted.bookings = (await client.query('DELETE FROM "Booking"')).rowCount;
    deleted.availabilitySlotServices = (
      await client.query('DELETE FROM "AvailabilitySlotService"')
    ).rowCount;
    deleted.availabilitySlots = (
      await client.query('DELETE FROM "AvailabilitySlot"')
    ).rowCount;
    await client.query("COMMIT");

    return { counts, deleted };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    exitWithError("DATABASE_URL není nastavené. Nelze vyčistit booking data.");
  }

  const { dryRun, confirm, testDatabase, expectedCounts } = parseArgs(process.argv.slice(2));

  if (process.env.NODE_ENV === "production") {
    exitWithError("Booking cleanup je v NODE_ENV=production zakázaný.");
  }

  if (confirm && (!testDatabase || !expectedCounts || typeof expectedCounts !== "object")) {
    exitWithError('Ostrý běh vyžaduje --test-database <název> a --expect-counts \'{"bookings":0,"availability_slots":0}\'.');
  }

  if (confirm && !dryRun) await assertTestDatabaseIdentity(process.env);

  const client = new Client({
    connectionString: withUtcPostgresTimezone(process.env.DATABASE_URL),
  });

  await client.connect();

  try {
    const identity = await client.query("SELECT current_database() AS database_name");
    const databaseName = identity.rows[0].database_name;
    if (
      confirm &&
      (databaseName !== testDatabase ||
        !/(^|[_-])(test|testing|dev|development|local|sandbox)([_-]|$)/i.test(databaseName) ||
        /(^|[_-])(prod|production)([_-]|$)/i.test(databaseName))
    ) {
      exitWithError(`Odmítnuto: připojená databáze „${databaseName}“ neodpovídá bezpečně identifikované testovací databázi.`);
    }

    const shouldDelete = !dryRun && confirm;
    let counts;
    let deleted;

    if (shouldDelete) {
      const result = await deleteBookingData(client, expectedCounts);
      counts = result.counts;
      deleted = result.deleted;
    } else {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      try {
        await client.query(`
          LOCK TABLE
            "AvailabilitySlot",
            "AvailabilitySlotService",
            "Booking",
            "BookingPayment",
            "VoucherRedemption",
            "AvailabilityAuditEvent",
            "AvailabilityOperation",
            "BookingActionToken",
            "BookingRescheduleLog",
            "BookingStatusHistory",
            "BookingSubmissionLog",
            "Client",
            "EmailLog"
          IN ACCESS SHARE MODE
        `);
        counts = await loadCounts(client);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }

    console.log("Booking cleanup summary:");
    console.log(formatCount("rezervace", counts.bookings));
    console.log(formatCount("platby (kaskádové smazání)", counts.booking_payments));
    console.log(formatCount("všechna voucherová čerpání (zachována)", counts.all_voucher_redemptions));
    console.log(formatCount("navázaná voucherová čerpání (blokují reset)", counts.voucher_redemptions));
    console.log(formatCount("osiřelá voucherová čerpání (zachována)", counts.orphan_voucher_redemptions));
    console.log(formatCount("sloty", counts.availability_slots));
    console.log(formatCount("vazby slot-služba", counts.availability_slot_services));
    console.log(formatCount("booking tokeny", counts.booking_action_tokens));
    console.log(formatCount("historie stavů", counts.booking_status_history));
    console.log(formatCount("logy přesunů", counts.booking_reschedule_logs));
    console.log(formatCount("navázané email logy", counts.related_email_logs));
    console.log(formatCount("navázané submission logy", counts.related_submission_logs));
    console.log(formatCount("osiřelé klientky", counts.orphan_clients));
    console.log(formatCount("auditní události dostupnosti (zachovány)", counts.availability_audit_events));
    console.log(formatCount("idempotentní operace dostupnosti (zachovány)", counts.availability_operations));

    if (dryRun || !confirm) {
      console.log("");
      console.log("Dry run only, nic nebylo smazáno.");
      console.log("Ostrý běh vyžaduje --confirm, --test-database <název> a přesné --expect-counts z tohoto přehledu.");
      return;
    }

    console.log("");
    console.log("Booking data cleanup hotový:");
    console.log(formatCount("smazané rezervace", deleted.bookings ?? 0));
    console.log(formatCount("smazané sloty", deleted.availabilitySlots ?? 0));
    console.log(formatCount("smazané vazby slot-služba", deleted.availabilitySlotServices ?? 0));
    console.log(formatCount("smazané booking tokeny", deleted.bookingActionTokens ?? 0));
    console.log(formatCount("smazaná historie stavů", deleted.bookingStatusHistory ?? 0));
    console.log(formatCount("smazané logy přesunů", deleted.bookingRescheduleLogs ?? 0));
    console.log(formatCount("smazané navázané email logy", deleted.relatedEmailLogs ?? 0));
    console.log(formatCount("smazané navázané submission logy", deleted.relatedSubmissionLogs ?? 0));
    console.log(formatCount("smazané osiřelé klientky", deleted.orphanClients ?? 0));
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  exitWithError("Booking cleanup selhal.", error instanceof Error ? error.stack : String(error));
});
