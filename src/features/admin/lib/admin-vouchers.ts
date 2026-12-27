import { Prisma, type VoucherStatus, type VoucherType } from "@/generated/prisma/client";

import { type AdminArea } from "@/config/navigation";
import { countVouchers as countMatchingVouchers, getVoucherDetail, listVouchers } from "@/features/vouchers/lib/voucher-read-models";
import { prisma } from "@/lib/prisma";
import { getVoucherTemplateById, listVoucherTemplatesForIssuance } from "@/features/vouchers/lib/voucher-template-repository";
import { getSiteSettings } from "@/lib/site-settings";
import {
  addVoucherValidityMonths,
  getVoucherPragueDateBoundary,
} from "@/features/vouchers/lib/voucher-validity-date";
import { addPragueCalendarDays } from "@/features/admin/lib/kpi-date-range";

export type AdminVoucherTypeFilter = "all" | "value" | "service";
export type AdminVoucherStatusFilter =
  | "all"
  | "active"
  | "partially_redeemed"
  | "redeemed"
  | "expired"
  | "cancelled"
  | "draft";

export type AdminVoucherFilters = {
  q: string;
  type: AdminVoucherTypeFilter;
  status: AdminVoucherStatusFilter;
};

export type AdminVoucherPagination = {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  firstItemNumber: number;
  lastItemNumber: number;
  hasPreviousPage: boolean;
  hasNextPage: boolean;
};

export const ADMIN_VOUCHER_PAGE_SIZE = 50;

const typeFilterToVoucherType: Record<Exclude<AdminVoucherTypeFilter, "all">, VoucherType> = {
  value: "VALUE",
  service: "SERVICE",
};

const statusFilterToVoucherStatus: Record<Exclude<AdminVoucherStatusFilter, "all">, VoucherStatus> = {
  active: "ACTIVE",
  partially_redeemed: "PARTIALLY_REDEEMED",
  redeemed: "REDEEMED",
  expired: "EXPIRED",
  cancelled: "CANCELLED",
  draft: "DRAFT",
};

function getSingleParam(value: string | string[] | undefined) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizePage(value: string) {
  const page = Number.parseInt(value, 10);
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

function normalizeSearchParams(
  searchParams?: Record<string, string | string[] | undefined>,
): AdminVoucherFilters {
  const type = getSingleParam(searchParams?.type);
  const status = getSingleParam(searchParams?.status);

  return {
    q: getSingleParam(searchParams?.q).slice(0, 64),
    type: isVoucherTypeFilter(type) ? type : "all",
    status: isVoucherStatusFilter(status) ? status : "all",
  };
}

function isVoucherTypeFilter(value: string): value is AdminVoucherTypeFilter {
  return value === "all" || value === "value" || value === "service";
}

function isVoucherStatusFilter(value: string): value is AdminVoucherStatusFilter {
  return (
    value === "all" ||
    value === "active" ||
    value === "partially_redeemed" ||
    value === "redeemed" ||
    value === "expired" ||
    value === "cancelled" ||
    value === "draft"
  );
}

export function getAdminVoucherHref(area: AdminArea, voucherId: string) {
  return area === "owner"
    ? `/admin/vouchery/${voucherId}`
    : `/admin/provoz/vouchery/${voucherId}`;
}

export function getAdminVoucherPdfHref(area: AdminArea, voucherId: string) {
  return `${getAdminVoucherHref(area, voucherId)}/pdf`;
}

export function getAdminVoucherPrintPdfHref(area: AdminArea, voucherId: string) {
  return `${getAdminVoucherPdfHref(area, voucherId)}/tisk`;
}

export function getAdminVouchersHref(area: AdminArea) {
  return area === "owner" ? "/admin/vouchery" : "/admin/provoz/vouchery";
}

export type AdminVoucherDetailData = NonNullable<Awaited<ReturnType<typeof getAdminVoucherDetailData>>>;
export type AdminVoucherCreatePageData = Awaited<ReturnType<typeof getAdminVoucherCreatePageData>>;

const pragueDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Prague",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const moneyFormatter = new Intl.NumberFormat("cs-CZ", {
  maximumFractionDigits: 0,
  style: "currency",
  currency: "CZK",
});

function formatDateInputValue(value: Date) {
  return pragueDateFormatter.format(value);
}

export function buildVoucherCreateInitialValues(
  today: Date,
  settings: Pick<Awaited<ReturnType<typeof getSiteSettings>>, "voucherDefaultTemplateId" | "voucherDefaultValidityMonths">,
  templates: readonly { id: string; key: string; allowedTypes: readonly string[] }[],
) {
  const defaultTemplate = templates.find((template) => template.id === settings.voucherDefaultTemplateId && template.allowedTypes.includes("VALUE"));

  return {
    type: "VALUE" as const,
    templateKey: defaultTemplate?.key ?? "",
    validFrom: formatDateInputValue(today),
    validUntil: formatDateInputValue(addVoucherValidityMonths(today, settings.voucherDefaultValidityMonths)),
  };
}

export async function getAdminVouchersPageData(
  area: AdminArea,
  searchParams?: Record<string, string | string[] | undefined>,
  now = new Date(),
) {
  const filters = normalizeSearchParams(searchParams);
  const soonThreshold = addPragueCalendarDays(now, 30);
  const currentPragueDateStart = getVoucherPragueDateBoundary(now, "start");
  const currentPragueDateEnd = getVoucherPragueDateBoundary(now, "end");
  const soonPragueDateEnd = getVoucherPragueDateBoundary(soonThreshold, "end");
  const openVoucherStatus = Prisma.sql`
    v."status" IN ('ACTIVE'::"VoucherStatus", 'PARTIALLY_REDEEMED'::"VoucherStatus")
  `;
  const activeVoucherValidity = Prisma.sql`
    v."validFrom" <= ${currentPragueDateEnd}
    AND (v."validUntil" IS NULL OR v."validUntil" >= ${currentPragueDateStart})
  `;
  const openVoucher = Prisma.sql`
    ${openVoucherStatus}
    AND ${activeVoucherValidity}
  `;
  const openServiceVoucher = Prisma.sql`${openVoucher} AND v."type" = 'SERVICE'::"VoucherType"`;
  const servicePrice = Prisma.sql`COALESCE(v."servicePriceSnapshotCzk", v."originalValueCzk")`;
  const remainingAmount = Prisma.sql`CASE WHEN v."type" = 'SERVICE'::"VoucherType"
    THEN ${servicePrice} ELSE v."remainingValueCzk" END`;
  const physical = Prisma.sql`${openVoucher} AND stock."voucherId" IS NOT NULL`;
  const emailed = Prisma.sql`${openVoucher} AND stock."voucherId" IS NULL AND sent."voucherId" IS NOT NULL`;
  const expiredVoucher = Prisma.sql`
    v."status" = 'EXPIRED'::"VoucherStatus"
    OR (
      ${openVoucherStatus}
      AND v."validFrom" <= ${currentPragueDateEnd}
      AND v."validUntil" IS NOT NULL
      AND v."validUntil" < ${currentPragueDateStart}
    )
  `;
  const requestedPage = normalizePage(getSingleParam(searchParams?.page));
  const voucherListFilters = {
    query: filters.q,
    type: filters.type === "all" ? "all" : typeFilterToVoucherType[filters.type],
    status: filters.status === "all" ? "all" : statusFilterToVoucherStatus[filters.status],
    now,
  } as const;

  const [statsRows, totalVoucherCount] = await Promise.all([
    prisma.$queryRaw<Array<{
      openCount: number;
      soonExpiringCount: number;
      redeemedCount: number;
      expiredCount: number;
      cancelledCount: number;
      remainingValueCzk: number;
      remainingServiceCount: number;
      remainingServiceValueCzk: number;
      missingServicePriceCount: number;
      physicalCount: number;
      physicalValueCzk: number;
      emailCount: number;
      emailValueCzk: number;
      physicalMissingCount: number;
      emailMissingCount: number;
    }>>(Prisma.sql`
      SELECT
        COUNT(*) FILTER (WHERE ${openVoucher})::int AS "openCount",
        COUNT(*) FILTER (
          WHERE ${openVoucher}
            AND v."validUntil" IS NOT NULL
            AND v."validUntil" <= ${soonPragueDateEnd}
        )::int AS "soonExpiringCount",
        COUNT(*) FILTER (WHERE v."status" = 'REDEEMED'::"VoucherStatus")::int AS "redeemedCount",
        COUNT(*) FILTER (WHERE ${expiredVoucher})::int AS "expiredCount",
        COUNT(*) FILTER (WHERE v."status" = 'CANCELLED'::"VoucherStatus")::int AS "cancelledCount",
        COALESCE(SUM(v."remainingValueCzk") FILTER (WHERE ${openVoucher} AND v."type" = 'VALUE'::"VoucherType"), 0)::float8 AS "remainingValueCzk",
        COUNT(*) FILTER (WHERE ${openServiceVoucher})::int AS "remainingServiceCount",
        COALESCE(SUM(${servicePrice}) FILTER (WHERE ${openServiceVoucher}), 0)::float8 AS "remainingServiceValueCzk",
        COUNT(*) FILTER (WHERE ${openServiceVoucher} AND ${servicePrice} IS NULL)::int AS "missingServicePriceCount",
        COUNT(*) FILTER (WHERE ${physical})::int AS "physicalCount",
        COALESCE(SUM(${remainingAmount}) FILTER (WHERE ${physical}), 0)::float8 AS "physicalValueCzk",
        COUNT(*) FILTER (WHERE ${physical} AND ${remainingAmount} IS NULL)::int AS "physicalMissingCount",
        COUNT(*) FILTER (WHERE ${emailed})::int AS "emailCount",
        COALESCE(SUM(${remainingAmount}) FILTER (WHERE ${emailed}), 0)::float8 AS "emailValueCzk",
        COUNT(*) FILTER (WHERE ${emailed} AND ${remainingAmount} IS NULL)::int AS "emailMissingCount"
      FROM "Voucher" v
      LEFT JOIN "VoucherStockItem" stock ON stock."voucherId" = v."id"
      LEFT JOIN (
        SELECT DISTINCT "payload"->>'voucherId' AS "voucherId"
        FROM "EmailLog"
        WHERE "type" = 'VOUCHER_SENT' AND "status" = 'SENT'
      ) sent ON sent."voucherId" = v."id"
    `),
      countMatchingVouchers(voucherListFilters),
  ]);

  const {
    openCount,
    soonExpiringCount,
    redeemedCount,
    expiredCount,
    cancelledCount,
    remainingValueCzk,
    remainingServiceCount,
    remainingServiceValueCzk,
    missingServicePriceCount,
    physicalCount,
    physicalValueCzk,
    physicalMissingCount,
    emailCount,
    emailValueCzk,
    emailMissingCount,
  } = statsRows[0] ?? {
    openCount: 0,
    soonExpiringCount: 0,
    redeemedCount: 0,
    expiredCount: 0,
    cancelledCount: 0,
    remainingValueCzk: 0,
    remainingServiceCount: 0,
    remainingServiceValueCzk: 0,
    missingServicePriceCount: 0,
    physicalCount: 0,
    physicalValueCzk: 0,
    physicalMissingCount: 0,
    emailCount: 0,
    emailValueCzk: 0,
    emailMissingCount: 0,
  };

  const totalPages = totalVoucherCount === 0 ? 1 : Math.ceil(totalVoucherCount / ADMIN_VOUCHER_PAGE_SIZE);
  const page = Math.min(requestedPage, totalPages);
  const vouchers = await listVouchers({
    ...voucherListFilters,
    take: ADMIN_VOUCHER_PAGE_SIZE,
    skip: (page - 1) * ADMIN_VOUCHER_PAGE_SIZE,
  });

  const remainingTotal = remainingValueCzk + remainingServiceValueCzk;
  const remainingByChannel = [
    { label: "Fyzické ze zásoby", count: physicalCount, amount: physicalValueCzk, missing: physicalMissingCount },
    { label: "Odeslané e-mailem", count: emailCount, amount: emailValueCzk, missing: emailMissingCount },
    {
      label: "Bez záznamu o odeslání",
      count: openCount - physicalCount - emailCount,
      amount: remainingTotal - physicalValueCzk - emailValueCzk,
      missing: missingServicePriceCount - physicalMissingCount - emailMissingCount,
    },
  ].filter((channel) => channel.count > 0).map((channel) => ({
    label: channel.label,
    count: channel.count,
    value: `${channel.missing > 0 ? "Min. " : ""}${moneyFormatter.format(channel.amount)}`,
  }));
  const serviceLabel =
    remainingServiceCount === 1 ? "služba" : remainingServiceCount <= 4 ? "služby" : "služeb";
  let remainingDetail = openCount > 0 ? "Jen hodnotové vouchery" : "Bez otevřených voucherů";
  if (remainingServiceCount > 0) {
    const serviceValue = missingServicePriceCount > 0
      ? `bez ceny: ${missingServicePriceCount}`
      : moneyFormatter.format(remainingServiceValueCzk);
    remainingDetail = `Z toho ${remainingServiceCount} ${serviceLabel} · ${serviceValue}`;
  }

  return {
    area,
    currentPath: getAdminVouchersHref(area),
    filters,
    vouchers: vouchers.map((voucher) => ({
      ...voucher,
      detailHref: getAdminVoucherHref(area, voucher.id),
    })),
    pagination: {
      page,
      pageSize: ADMIN_VOUCHER_PAGE_SIZE,
      totalCount: totalVoucherCount,
      totalPages,
      firstItemNumber: totalVoucherCount === 0 ? 0 : (page - 1) * ADMIN_VOUCHER_PAGE_SIZE + 1,
      lastItemNumber: Math.min(page * ADMIN_VOUCHER_PAGE_SIZE, totalVoucherCount),
      hasPreviousPage: page > 1,
      hasNextPage: page < totalPages,
    } satisfies AdminVoucherPagination,
    remainingByChannel,
    stats: [
      {
        label: "Zbývá k uplatnění",
        value: `${missingServicePriceCount > 0 ? "Min. " : ""}${moneyFormatter.format(remainingTotal)}`,
        tone: "accent" as const,
        detail: remainingDetail,
      },
      {
        label: "Otevřené vouchery",
        value: String(openCount),
        detail: "Aktivní a částečně čerpané",
      },
      {
        label: "Brzy expirují",
        value: String(soonExpiringCount),
        tone: soonExpiringCount > 0 ? ("warning" as const) : undefined,
        detail: "Do 30 dnů",
      },
      {
        label: "Uzavřené",
        value: String(redeemedCount + expiredCount + cancelledCount),
        tone: "muted" as const,
        detail: "Uplatněné, propadlé, zrušené",
      },
    ],
  };
}

export async function getAdminVoucherDetailData(area: AdminArea, voucherId: string) {
  const voucher = await getVoucherDetail(voucherId);

  if (!voucher) {
    return null;
  }

  const template = voucher.templateId ? await getVoucherTemplateById(voucher.templateId) : null;
  return {
    ...voucher,
    templateLabel: template?.label ?? "Chybějící šablona",
    area,
    listHref: getAdminVouchersHref(area),
    detailHref: getAdminVoucherHref(area, voucher.id),
    pdfHref: getAdminVoucherPdfHref(area, voucher.id),
    printPdfHref: getAdminVoucherPrintPdfHref(area, voucher.id),
    redemptions: voucher.redemptions.map((redemption) => ({
      ...redemption,
      bookingHref: redemption.booking
        ? area === "owner"
          ? `/admin/rezervace/${redemption.booking.id}`
          : `/admin/provoz/rezervace/${redemption.booking.id}`
        : null,
    })),
  };
}

export async function getAdminVoucherCreatePageData(area: AdminArea) {
  const today = new Date();
  const [settings, services, persistedTemplates] = await Promise.all([getSiteSettings(), prisma.service.findMany({
    where: {
      isActive: true,
      priceFromCzk: { not: null },
    },
    orderBy: [
      { category: { sortOrder: "asc" } },
      { sortOrder: "asc" },
      { name: "asc" },
    ],
    select: {
      id: true,
      name: true,
      publicName: true,
      durationMinutes: true,
      priceFromCzk: true,
      category: {
        select: {
          name: true,
          isActive: true,
        },
      },
    },
  }), listVoucherTemplatesForIssuance()]);
  const templates = persistedTemplates;
  const defaultTemplate = templates.find((template) => template.id === settings.voucherDefaultTemplateId);

  return {
    area,
    listHref: getAdminVouchersHref(area),
    services,
    templates,
    initialValues: {
      type: "VALUE" as const,
      templateKey: defaultTemplate?.allowedTypes.includes("VALUE") ? defaultTemplate.key : "",
      validFrom: formatDateInputValue(today),
      validUntil: formatDateInputValue(addVoucherValidityMonths(today, settings.voucherDefaultValidityMonths)),
    },
  };
}
