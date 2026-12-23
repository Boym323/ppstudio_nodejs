import "dotenv/config";

import { AdminSecurityEventType, Prisma } from "@/generated/prisma/client";
import type { prisma as prismaClient } from "@/lib/prisma";

class DatabaseTargetConfirmationError extends Error {}

function parseDatabaseTarget(databaseUrl: string) {
  const parsed = new URL(databaseUrl);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  const schema = parsed.searchParams.get("schema") ?? "public";
  return `${parsed.hostname}:${parsed.port || "5432"}/${database}?schema=${schema}`;
}

function requireConfirmedDatabaseTarget() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new DatabaseTargetConfirmationError("DATABASE_URL není nastaveno.");

  const expectedTarget = parseDatabaseTarget(databaseUrl);
  const confirmation = process.argv.find((argument) => argument.startsWith("--confirm-target="))?.slice("--confirm-target=".length);
  if (confirmation !== expectedTarget) {
    throw new DatabaseTargetConfirmationError(`Čtecí report DB odmítl. Zadej přesné --confirm-target=${expectedTarget}.`);
  }

  return expectedTarget;
}

function daysAgo(now: Date, days: number) {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

function monthsAgo(now: Date, months: number) {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  return cutoff;
}

function yearsAgo(now: Date, years: number) {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
  return cutoff;
}

async function printReport(prisma: typeof prismaClient, target: string) {
  const asOf = new Date();
  const cutoff90d = daysAgo(asOf, 90);
  const cutoff12m = monthsAgo(asOf, 12);
  const cutoff2y = yearsAgo(asOf, 2);
  const cutoff5y = yearsAgo(asOf, 5);
  const serverError: Prisma.BookingSubmissionLogWhereInput = {
    OR: [
      { failureCode: { in: ["TEMPORARY_FAILURE", "SCHEMA_MISMATCH", "UNEXPECTED_ERROR"] } },
      { failureCode: { startsWith: "PUBLIC_VOUCHER_VERIFY_", endsWith: "_UNKNOWN_ERROR" } },
    ],
  };
  const legacyRecovery: Prisma.BookingSubmissionLogWhereInput = {
    failureCode: { startsWith: "ADMIN_RECOVERY_" },
  };

  const [
    authSecurity90d,
    recoverySecurity5y,
    adminUserAudit5y,
    bookingSubmission90d,
    bookingServerErrors12m,
    bookingRecovery5y,
    bookingHistory5y,
    rescheduleHistory5y,
    paymentHistory5y,
    voucherRedemption5y,
    availability2y,
    emailLogs12m,
    emailPayloads90d,
    voucherChanges5y,
    serviceChanges5y,
    servicePriceChanges5y,
    settingsChanges5y,
  ] = await Promise.all([
    prisma.adminSecurityEvent.count({ where: { eventType: { in: [AdminSecurityEventType.ADMIN_LOGIN, AdminSecurityEventType.ADMIN_INVITE_ACTIVATION] }, createdAt: { lt: cutoff90d } } }),
    prisma.adminSecurityEvent.count({ where: { eventType: AdminSecurityEventType.ADMIN_RECOVERY, createdAt: { lt: cutoff5y } } }),
    prisma.adminUserAuditEvent.count({ where: { createdAt: { lt: cutoff5y } } }),
    prisma.bookingSubmissionLog.count({ where: {
      createdAt: { lt: cutoff90d },
      OR: [{ failureCode: null }, { NOT: [serverError, legacyRecovery] }],
    } }),
    prisma.bookingSubmissionLog.count({ where: { createdAt: { lt: cutoff12m }, ...serverError } }),
    prisma.bookingSubmissionLog.count({ where: { createdAt: { lt: cutoff5y }, ...legacyRecovery } }),
    prisma.bookingStatusHistory.count({ where: { createdAt: { lt: cutoff5y } } }),
    prisma.bookingRescheduleLog.count({ where: { createdAt: { lt: cutoff5y } } }),
    prisma.bookingPayment.count({ where: { createdAt: { lt: cutoff5y } } }),
    prisma.voucherRedemption.count({ where: { redeemedAt: { lt: cutoff5y } } }),
    prisma.availabilityAuditEvent.count({ where: { createdAt: { lt: cutoff2y } } }),
    prisma.emailLog.count({ where: { createdAt: { lt: cutoff12m } } }),
    prisma.emailLog.count({ where: { createdAt: { lt: cutoff90d }, OR: [{ payload: { not: Prisma.DbNull } }, { trackingRawPayload: { not: Prisma.DbNull } }, { deliverySnapshot: { not: Prisma.DbNull } }] } }),
    prisma.voucherChangeLog.count({ where: { createdAt: { lt: cutoff5y } } }),
    prisma.serviceChangeLog.count({ where: { createdAt: { lt: cutoff5y } } }),
    prisma.servicePriceChangeLog.count({ where: { createdAt: { lt: cutoff5y } } }),
    prisma.siteSettingsChangeLog.count({ where: { createdAt: { lt: cutoff5y } } }),
  ]);

  const tableNames = [
    "AdminSecurityEvent",
    "AdminUserAuditEvent",
    "BookingSubmissionLog",
    "BookingStatusHistory",
    "BookingRescheduleLog",
    "BookingPayment",
    "VoucherRedemption",
    "AvailabilityAuditEvent",
    "EmailLog",
    "VoucherChangeLog",
    "ServiceChangeLog",
    "ServicePriceChangeLog",
    "SiteSettingsChangeLog",
  ];
  const tableSizes = await prisma.$queryRaw<Array<{ tableName: string; bytes: bigint }>>(Prisma.sql`
    SELECT
      relname AS "tableName",
      pg_total_relation_size(relid) AS bytes
    FROM pg_stat_user_tables
    WHERE schemaname = 'public'
      AND relname IN (${Prisma.join(tableNames)})
    ORDER BY relname
  `);

  console.log(JSON.stringify({
    report: "log-retention-dry-run",
    asOf: asOf.toISOString(),
    databaseTarget: target,
    deletionsPerformed: false,
    retentionPolicyApproved: false,
    candidateCounts: {
      adminSecurityEventsLoginInviteOlderThan90Days: authSecurity90d,
      adminRecoverySecurityEventsOlderThan5Years: recoverySecurity5y,
      adminUserAuditEventsOlderThan5Years: adminUserAudit5y,
      bookingSubmissionLogsOlderThan90Days: bookingSubmission90d,
      bookingSubmissionServerErrorsOlderThan12Months: bookingServerErrors12m,
      legacyAdminRecoverySubmissionLogsOlderThan5Years: bookingRecovery5y,
      bookingStatusHistoryOlderThan5Years: bookingHistory5y,
      bookingRescheduleLogsOlderThan5Years: rescheduleHistory5y,
      bookingPaymentsOlderThan5Years: paymentHistory5y,
      voucherRedemptionsOlderThan5Years: voucherRedemption5y,
      availabilityAuditEventsOlderThan2Years: availability2y,
      emailLogsOlderThan12Months: emailLogs12m,
      emailPayloadTrackingOrSnapshotOlderThan90Days: emailPayloads90d,
      voucherChangesOlderThan5Years: voucherChanges5y,
      serviceChangesOlderThan5Years: serviceChanges5y,
      servicePriceChangesOlderThan5Years: servicePriceChanges5y,
      settingsChangesOlderThan5Years: settingsChanges5y,
    },
    tableSizes: tableSizes.map(({ tableName, bytes }) => ({ tableName, bytes: Number(bytes) })),
  }, null, 2));
}

async function main() {
  const target = requireConfirmedDatabaseTarget();
  const { prisma } = await import("@/lib/prisma");
  try {
    await printReport(prisma, target);
  } finally {
    await prisma.$disconnect();
  }
}

main()
  .catch((error: unknown) => {
    if (error instanceof DatabaseTargetConfirmationError) {
      console.error(error.message);
    } else {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.error("Log retention report failed", { errorName });
    }
    process.exitCode = 1;
  });
