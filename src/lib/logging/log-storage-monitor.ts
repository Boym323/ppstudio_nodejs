import { Prisma } from "@/generated/prisma/client";

import { sendOwnerSystemErrorPushover } from "@/lib/notifications/pushover-core";
import { claimPushoverNotificationCooldown } from "@/lib/notifications/pushover-cooldown";
import { prisma } from "@/lib/prisma";

const SNAPSHOT_SETTING_KEY = "logging-table-size-snapshots";
const DAY_MS = 24 * 60 * 60 * 1_000;
const MINIMUM_DAILY_GROWTH_BYTES = 100 * 1024 * 1024;
const MONITORED_TABLES = [
  "AdminSecurityEvent", "AdminUserAuditEvent", "BookingSubmissionLog", "BookingStatusHistory",
  "BookingRescheduleLog", "BookingPayment", "VoucherRedemption", "AvailabilityAuditEvent",
  "EmailLog", "VoucherChangeLog", "ServiceChangeLog", "ServicePriceChangeLog", "SiteSettingsChangeLog",
] as const;

type SizeSnapshot = { day: string; sizes: Record<string, number> };
function asSnapshots(value: Prisma.JsonValue | null | undefined): SizeSnapshot[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const day = entry.day;
    const sizes = entry.sizes;
    if (typeof day !== "string" || !sizes || typeof sizes !== "object" || Array.isArray(sizes)) return [];
    const safeSizes: Record<string, number> = {};
    for (const [name, bytes] of Object.entries(sizes)) if (typeof bytes === "number" && Number.isFinite(bytes)) safeSizes[name] = bytes;
    return [{ day, sizes: safeSizes }];
  });
}
function dayKey(date: Date) { return date.toISOString().slice(0, 10); }
function findBaseline(snapshots: SizeSnapshot[], now: Date, days: number) {
  const target = dayKey(new Date(now.getTime() - days * DAY_MS));
  const oldest = dayKey(new Date(now.getTime() - (days + 2) * DAY_MS));
  return snapshots.findLast((snapshot) => snapshot.day >= oldest && snapshot.day <= target);
}
function formatBytes(bytes: number) { return `${(bytes / 1024 / 1024).toFixed(0)} MB`; }

export async function runLogStorageGrowthCheck(now = new Date()) {
  const tableSizes = await prisma.$queryRaw<Array<{ tableName: string; bytes: bigint }>>(Prisma.sql`
    SELECT relname AS "tableName", pg_total_relation_size(relid) AS bytes
    FROM pg_stat_user_tables
    WHERE schemaname = 'public' AND relname IN (${Prisma.join([...MONITORED_TABLES])})
  `);
  const current: SizeSnapshot = {
    day: dayKey(now),
    sizes: Object.fromEntries(tableSizes.map(({ tableName, bytes }) => [tableName, Number(bytes)])),
  };
  const snapshots = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('logging-table-size-snapshots', 0))`;
    const previous = await tx.setting.findUnique({ where: { key: SNAPSHOT_SETTING_KEY }, select: { value: true } });
    const history = asSnapshots(previous?.value).filter((snapshot) => snapshot.day !== current.day);
    const updated = [...history, current].sort((a, b) => a.day.localeCompare(b.day));
    await tx.setting.upsert({
      where: { key: SNAPSHOT_SETTING_KEY },
      create: { key: SNAPSHOT_SETTING_KEY, value: updated as Prisma.InputJsonValue, description: "Agregované denní velikosti auditních tabulek pro provozní upozornění." },
      update: { value: updated as Prisma.InputJsonValue },
    });
    return updated;
  });

  const previousWeek = findBaseline(snapshots, now, 14);
  const lastWeek = findBaseline(snapshots, now, 7);
  if (!previousWeek || !lastWeek) return { baselineReady: false, alerts: [] as string[] };

  const previousDays = (Date.parse(lastWeek.day) - Date.parse(previousWeek.day)) / DAY_MS;
  const recentDays = (Date.parse(current.day) - Date.parse(lastWeek.day)) / DAY_MS;
  const alerts: string[] = [];
  for (const tableName of MONITORED_TABLES) {
    const previous = previousWeek.sizes[tableName];
    const middle = lastWeek.sizes[tableName];
    const currentSize = current.sizes[tableName];
    if (previous === undefined || middle === undefined || currentSize === undefined) continue;
    const previousDailyGrowth = (middle - previous) / previousDays;
    const recentDailyGrowth = (currentSize - middle) / recentDays;
    if (recentDailyGrowth < MINIMUM_DAILY_GROWTH_BYTES || recentDailyGrowth < Math.max(0, previousDailyGrowth) * 2) continue;
    const claimed = await claimPushoverNotificationCooldown({
      eventType: "LOG_STORAGE_GROWTH", sourceKey: tableName, cooldownMs: DAY_MS, now,
    });
    if (!claimed) continue;
    alerts.push(tableName);
    await sendOwnerSystemErrorPushover({
      title: "PP Studio – rychlý růst logů",
      message: `Tabulka ${tableName} rostla za posledních ${recentDays} dní v průměru o ${formatBytes(recentDailyGrowth)} denně. V předchozím období (${previousDays} dní) byla denní změna ${formatBytes(previousDailyGrowth)}. Prah je 100 MB denně a alespoň dvojnásobek předchozího růstu.`,
      context: { contextId: `log-storage-growth:${tableName}`, tableName },
    });
  }
  return { baselineReady: true, alerts };
}
