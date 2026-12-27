import { Prisma } from "@/generated/prisma/client";
import { getVoucherPragueDateBoundary } from "@/features/vouchers/lib/voucher-validity-date";
import { prisma } from "@/lib/prisma";
import type { KpiDateRange, KpiVoucherRow } from "../types/kpi-dashboard";

// Oba přehledy používají stejný pražský den, historickou cenu a pořadí způsobů vydání.
export function voucherReportSql(now: Date) {
  const openStatus = Prisma.sql`v."status" IN ('ACTIVE', 'PARTIALLY_REDEEMED')`;
  const open = Prisma.sql`
    ${openStatus}
    AND v."validFrom" <= ${getVoucherPragueDateBoundary(now, "end")}
    AND (v."validUntil" IS NULL OR v."validUntil" >= ${getVoucherPragueDateBoundary(now, "start")})
  `;
  const servicePrice = Prisma.sql`COALESCE(v."servicePriceSnapshotCzk", v."originalValueCzk")`;
  const remaining = Prisma.sql`CASE WHEN v."type" = 'SERVICE' THEN ${servicePrice} ELSE v."remainingValueCzk" END`;
  const channel = Prisma.sql`CASE
    WHEN stock."voucherId" IS NOT NULL THEN 'physical'
    WHEN sent."voucherId" IS NOT NULL THEN 'email'
    ELSE 'other'
  END`;
  const joins = Prisma.sql`
    LEFT JOIN "VoucherStockItem" stock ON stock."voucherId" = v."id"
    LEFT JOIN (
      SELECT DISTINCT "payload"->>'voucherId' AS "voucherId"
      FROM "EmailLog"
      WHERE "type" = 'VOUCHER_SENT' AND "status" = 'SENT'
    ) sent ON sent."voucherId" = v."id"
  `;
  return { openStatus, open, servicePrice, remaining, channel, joins };
}

export async function getKpiVoucherReport(range: KpiDateRange, now: Date) {
  const { open, servicePrice, remaining, channel, joins } = voucherReportSql(now);
  const issued = Prisma.sql`v."issuedAt" >= ${range.start} AND v."issuedAt" < ${range.end} AND v."status" <> 'DRAFT'`;
  return prisma.$queryRaw<KpiVoucherRow[]>(Prisma.sql`
    WITH vouchers AS (
      SELECT v."id", v."type"::text AS type, ${channel} AS channel,
        ${issued} AS issued, ${open} AS available,
        CASE WHEN v."type" = 'SERVICE' THEN ${servicePrice} ELSE v."originalValueCzk" END AS original,
        ${remaining} AS balance
      FROM "Voucher" v
      ${joins}
    ), events AS (
      SELECT "id", type, channel, 'issued' AS kind, original AS amount FROM vouchers WHERE issued
      UNION ALL
      SELECT "id", type, channel, 'remaining', balance FROM vouchers WHERE available
      UNION ALL
      SELECT v."id", v.type, v.channel, 'redeemed', r."amountCzk"
      FROM "VoucherRedemption" r JOIN vouchers v ON v."id" = r."voucherId"
      WHERE r."redeemedAt" >= ${range.start} AND r."redeemedAt" < ${range.end}
    )
    SELECT COALESCE(type, channel, 'total') AS "group",
      COUNT(*) FILTER (WHERE kind = 'issued')::int AS "issuedCount",
      COALESCE(SUM(amount) FILTER (WHERE kind = 'issued'), 0)::float8 AS "issuedCzk",
      COUNT(*) FILTER (WHERE kind = 'issued' AND amount IS NULL)::int AS "issuedMissing",
      COUNT(DISTINCT "id") FILTER (WHERE kind = 'redeemed')::int AS "redeemedCount",
      COALESCE(SUM(amount) FILTER (WHERE kind = 'redeemed'), 0)::float8 AS "redeemedCzk",
      COUNT(*) FILTER (WHERE kind = 'redeemed' AND amount IS NULL)::int AS "redeemedMissing",
      COUNT(*) FILTER (WHERE kind = 'remaining')::int AS "remainingCount",
      COALESCE(SUM(amount) FILTER (WHERE kind = 'remaining'), 0)::float8 AS "remainingCzk",
      COUNT(*) FILTER (WHERE kind = 'remaining' AND amount IS NULL)::int AS "remainingMissing"
    FROM events
    GROUP BY GROUPING SETS ((), (type), (channel))
  `);
}
