import { BookingPaymentStatus, BookingStatus, VoucherType } from "@/generated/prisma/browser";
import { Prisma } from "@/generated/prisma/client";

import { type AdminArea } from "@/config/navigation";
import { CLIENT_MERGE_AUDIT_MARKER, isMergedClientProfile, mergedClientTargetId } from "@/features/clients/lib/client-merge-marker";
import {
  clientListSearchParamsSchema,
  normalizeClientListPage,
  type ClientListQuickFilterValue,
  type ClientListSortValue,
  type ClientListViewValue,
} from "@/features/admin/lib/admin-client-validation";
import {
  getAdminBookingHref,
  getBookingSourceLabel,
} from "@/features/admin/lib/booking/booking-display";
import { getBookingStatusLabel } from "@/features/booking/lib/booking-status-presentation";
import {
  getClientCrmSummary,
  type ClientCrmSummary,
} from "@/features/clients/lib/client-crm-summary";
import {
  buildClientPhoneHref,
  formatClientPhoneForDisplay,
} from "@/features/booking/lib/client-phone";
import { getRetentionBandDateBounds, getWeeksWithoutVisit } from "@/features/admin/lib/kpi-retention";
import { prisma } from "@/lib/prisma";

const formatDate = new Intl.DateTimeFormat("cs-CZ", {
  day: "numeric",
  month: "numeric",
  year: "numeric",
  timeZone: "Europe/Prague",
});

const formatDateTime = new Intl.DateTimeFormat("cs-CZ", {
  day: "numeric",
  month: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Prague",
});

const clientPageSize = 50;

export type AdminClientsListItem = {
  id: string;
  href: string;
  fullName: string;
  email: string;
  emailHref: string | null;
  phoneDisplay: string;
  phoneHref: string | null;
  isActive: boolean;
  totalBookings: number;
  totalRevenueCzk: number;
  lastVisitLabel: string;
  lastServiceName: string | null;
  weeksWithoutVisit: number | null;
  nextBookingLabel: string;
  hasNote: boolean;
  isTestRecord: boolean;
};

function formatDateLabel(value: Date | null | undefined) {
  if (!value) {
    return "Bez data";
  }

  return formatDate.format(value);
}

function formatDateTimeLabel(value: Date | null | undefined) {
  if (!value) {
    return "Bez času";
  }

  return formatDateTime.format(value);
}

function formatBookingDateLabel(startsAt: Date, endsAt: Date) {
  return `${formatDateTimeLabel(startsAt)} - ${new Intl.DateTimeFormat("cs-CZ", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Prague",
  }).format(endsAt)}`;
}

function normalizeSearchParams(searchParams?: Record<string, string | string[] | undefined>) {
  const parsed = clientListSearchParamsSchema.safeParse({
    query: typeof searchParams?.query === "string" ? searchParams.query : undefined,
    view: typeof searchParams?.view === "string" ? searchParams.view : undefined,
    status: typeof searchParams?.status === "string" ? searchParams.status : undefined,
    sort: typeof searchParams?.sort === "string" ? searchParams.sort : undefined,
    quick: typeof searchParams?.quick === "string" ? searchParams.quick : undefined,
    retention: typeof searchParams?.retention === "string" ? searchParams.retention : undefined,
    retentionAt: typeof searchParams?.retentionAt === "string" ? searchParams.retentionAt : undefined,
    page: typeof searchParams?.page === "string" ? searchParams.page : undefined,
  });

  const defaults = {
    query: "",
    view: "all" as ClientListViewValue,
    sort: "recent" as ClientListSortValue,
    quick: "all" as ClientListQuickFilterValue,
    retention: undefined as "8_11" | "12_15" | "16_plus" | undefined,
    retentionAt: undefined as string | undefined,
    page: 1,
  };

  if (!parsed.success) {
    return defaults;
  }

  return {
    query: parsed.data.query ?? defaults.query,
    view: (() => {
      if (parsed.data.view) return parsed.data.view;
      if (parsed.data.retention) return "outreach";
      if (parsed.data.status === "inactive") return "inactive";
      if (parsed.data.quick === "no_contact") return "no_contact";
      if (parsed.data.quick === "new_30") return "new";
      return "all";
    })(),
    sort: parsed.data.sort ?? defaults.sort,
    quick: ["upcoming", "outreach", "new"].includes(parsed.data.view ?? (parsed.data.retention ? "outreach" : ""))
      ? "all"
      : (parsed.data.quick === "no_contact" || parsed.data.quick === "new_30" ? "all" : parsed.data.quick ?? defaults.quick),
    retention: (parsed.data.view ?? (parsed.data.retention ? "outreach" : "all")) === "outreach" ? parsed.data.retention : undefined,
    retentionAt: (parsed.data.view ?? (parsed.data.retention ? "outreach" : "all")) === "outreach" ? parsed.data.retentionAt : undefined,
    page: normalizeClientListPage(parsed.data.page),
  };
}

function hasInternalNoteWhere(): Prisma.ClientWhereInput {
  return {
    AND: [
      {
        internalNote: {
          not: null,
        },
      },
      {
        internalNote: {
          not: "",
        },
      },
    ],
  };
}

function hasNoContactWhere(): Prisma.ClientWhereInput {
  return {
    AND: [
      {
        OR: [{ email: null }, { email: "" }],
      },
      {
        OR: [{ phone: null }, { phone: "" }],
      },
    ],
  };
}

function buildClientWhere(
  filters: ReturnType<typeof normalizeSearchParams>,
  recentThreshold: Date,
  now: Date,
): Prisma.ClientWhereInput {
  const where: Prisma.ClientWhereInput = {};
  const andFilters: Prisma.ClientWhereInput[] = [];

  where.isActive = filters.view === "inactive" ? false : true;

  if (filters.query) {
    where.OR = [
      { fullName: { contains: filters.query, mode: "insensitive" } },
      { email: { contains: filters.query, mode: "insensitive" } },
      { phone: { contains: filters.query, mode: "insensitive" } },
      { internalNote: { contains: filters.query, mode: "insensitive" } },
    ];
  }

  if (filters.view === "upcoming") {
    andFilters.push({ bookings: { some: { status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] }, scheduledStartsAt: { gte: now } } } });
  }
  if (filters.view === "new") andFilters.push({ createdAt: { gte: recentThreshold } });
  if (filters.view === "no_contact") andFilters.push(hasNoContactWhere());
  if (filters.view === "outreach" && !filters.retention) {
    const { end: eightWeeksBoundary } = getRetentionBandDateBounds("8_11", now);
    andFilters.push(
      { bookings: { some: { status: BookingStatus.COMPLETED, scheduledStartsAt: { lt: eightWeeksBoundary } } } },
      { bookings: { none: { status: BookingStatus.COMPLETED, scheduledStartsAt: { gte: eightWeeksBoundary, lt: now } } } },
      { bookings: { none: { status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] }, scheduledStartsAt: { gte: now } } } },
    );
  }

  switch (filters.quick) {
    case "with_booking":
      andFilters.push({
        bookings: {
          some: {},
        },
      });
      break;
    case "without_booking":
      andFilters.push({
        bookings: {
          none: {},
        },
      });
      break;
    case "noted":
      andFilters.push(hasInternalNoteWhere());
      break;
    case "all":
    default:
      break;
  }

  if (filters.view === "outreach" && filters.retention) {
    const bounds = getRetentionBandDateBounds(filters.retention, now);
    andFilters.push(
      { isActive: true },
      { bookings: { some: { status: BookingStatus.COMPLETED, scheduledStartsAt: { lt: bounds.end, ...(bounds.start ? { gte: bounds.start } : {}) } } } },
      { bookings: { none: { status: BookingStatus.COMPLETED, scheduledStartsAt: { gte: bounds.end, lt: now } } } },
    );
  }

  if (andFilters.length > 0) {
    where.AND = andFilters;
  }

  return where;
}

function buildClientOrderBy(sort: Extract<ClientListSortValue, "name" | "created">): Prisma.ClientOrderByWithRelationInput[] {
  switch (sort) {
    case "name":
      return [{ fullName: "asc" }, { id: "asc" }];
    case "created":
      return [{ createdAt: "desc" }, { id: "desc" }];
  }
}

function buildClientSqlPredicate(
  filters: ReturnType<typeof normalizeSearchParams>,
  recentThreshold: Date,
  retentionReference: Date,
) {
  const clauses: Prisma.Sql[] = [];

  clauses.push(Prisma.sql`c."isActive" = ${filters.view !== "inactive"}`);
  if (filters.query) {
    const query = `%${filters.query}%`;
    clauses.push(Prisma.sql`(c."fullName" ILIKE ${query} OR c.email ILIKE ${query} OR c.phone ILIKE ${query} OR c."internalNote" ILIKE ${query})`);
  }

  if (filters.view === "upcoming") {
    clauses.push(Prisma.sql`COALESCE(booking_stats."hasUpcoming", false)`);
  }
  if (filters.view === "new") clauses.push(Prisma.sql`c."createdAt" >= ${recentThreshold}`);
  if (filters.view === "no_contact") clauses.push(Prisma.sql`(c.email IS NULL OR c.email = '') AND (c.phone IS NULL OR c.phone = '')`);
  if (filters.view === "outreach" && !filters.retention) {
    const { end: eightWeeksBoundary } = getRetentionBandDateBounds("8_11", retentionReference);
    clauses.push(
      Prisma.sql`booking_stats."lastVisitAt" < ${eightWeeksBoundary}`,
      Prisma.sql`NOT COALESCE(booking_stats."hasUpcoming", false)`,
    );
  }

  switch (filters.quick) {
    case "with_booking":
      clauses.push(Prisma.sql`booking_stats."clientId" IS NOT NULL`);
      break;
    case "without_booking":
      clauses.push(Prisma.sql`booking_stats."clientId" IS NULL`);
      break;
    case "noted":
      clauses.push(Prisma.sql`c."internalNote" IS NOT NULL AND c."internalNote" <> ''`);
      break;
  }

  if (filters.view === "outreach" && filters.retention) {
    const bounds = getRetentionBandDateBounds(filters.retention, retentionReference);
    clauses.push(
      Prisma.sql`c."isActive" = true`,
      bounds.start
        ? Prisma.sql`booking_stats."lastVisitAt" >= ${bounds.start} AND booking_stats."lastVisitAt" < ${bounds.end}`
        : Prisma.sql`booking_stats."lastVisitAt" < ${bounds.end}`,
    );
  }

  return clauses.length > 0 ? Prisma.join(clauses, " AND ") : Prisma.sql`TRUE`;
}

function buildClientSqlWhere(
  filters: ReturnType<typeof normalizeSearchParams>,
  recentThreshold: Date,
  retentionReference: Date,
) {
  return Prisma.sql`WHERE ${buildClientSqlPredicate(filters, recentThreshold, retentionReference)}`;
}

function buildBookingStatsCte(
  retentionReference: Date,
  needs: {
    lastVisit: boolean;
    total: boolean;
    revenue?: boolean;
    nextBooking: boolean;
    upcoming: boolean;
  },
  totalReference = retentionReference,
) {
  const columns: Prisma.Sql[] = [Prisma.sql`b."clientId"`];
  const financialCtes = needs.revenue
    ? Prisma.sql`
      booking_direct_payments AS (
        SELECT "bookingId", SUM(GREATEST("amountCzk", 0)) AS "directPaidCzk"
        FROM "BookingPayment"
        WHERE "status" <> ${BookingPaymentStatus.VOIDED}
        GROUP BY "bookingId"
      ),
      booking_voucher_redemptions AS (
        SELECT
          redemption."bookingId",
          SUM(GREATEST(redemption."amountCzk", 0)) FILTER (WHERE voucher."type" <> ${VoucherType.SERVICE}) AS "valueVoucherCzk",
          BOOL_OR(voucher."type" = ${VoucherType.SERVICE} AND redemption."serviceId" = booking."serviceId") AS "hasMatchingServiceVoucher"
        FROM "VoucherRedemption" redemption
        JOIN "Voucher" voucher ON voucher."id" = redemption."voucherId"
        JOIN "Booking" booking ON booking."id" = redemption."bookingId"
        GROUP BY redemption."bookingId"
      ),
      booking_financials AS (
        SELECT
          booking."id",
          GREATEST(COALESCE(booking."finalPriceCzk", booking."servicePriceFromCzk", service."priceFromCzk", 0), 0) AS "totalPriceCzk",
          GREATEST(
            COALESCE(direct."directPaidCzk", 0)
            + COALESCE(voucher."valueVoucherCzk", 0)
            + CASE
              WHEN voucher."hasMatchingServiceVoucher" THEN LEAST(
                GREATEST(COALESCE(booking."finalPriceCzk", booking."servicePriceFromCzk", service."priceFromCzk", 0), 0),
                GREATEST(COALESCE(booking."servicePriceFromCzk", service."priceFromCzk", 0), 0)
              )
              ELSE 0
            END,
            0
          ) AS "paidCzk"
        FROM "Booking" booking
        JOIN "Service" service ON service."id" = booking."serviceId"
        LEFT JOIN booking_direct_payments direct ON direct."bookingId" = booking."id"
        LEFT JOIN booking_voucher_redemptions voucher ON voucher."bookingId" = booking."id"
      ),
    `
    : Prisma.sql``;

  if (needs.lastVisit) {
    columns.push(Prisma.sql`
      MAX(b."scheduledStartsAt") FILTER (
        WHERE b.status = ${BookingStatus.COMPLETED}
          AND b."scheduledStartsAt" < ${retentionReference}
      ) AS "lastVisitAt"`);
  }
  if (needs.total) {
    columns.push(Prisma.sql`
      COUNT(*) FILTER (
        WHERE b.status = ${BookingStatus.COMPLETED}
          OR (
            b.status IN (${BookingStatus.PENDING}, ${BookingStatus.CONFIRMED})
            AND b."scheduledStartsAt" >= ${totalReference}
          )
      )::int AS total`);
  }
  if (needs.revenue) {
    columns.push(Prisma.sql`
      COALESCE(SUM(
        CASE
          WHEN b.status = ${BookingStatus.COMPLETED}
            AND financials."paidCzk" >= financials."totalPriceCzk"
          THEN financials."totalPriceCzk"
          ELSE 0
        END
      ), 0)::int AS revenue`);
  }
  if (needs.nextBooking) {
    columns.push(Prisma.sql`
      MIN(b."scheduledStartsAt") FILTER (
        WHERE b.status IN (${BookingStatus.PENDING}, ${BookingStatus.CONFIRMED})
          AND b."scheduledStartsAt" >= ${retentionReference}
      ) AS "nextBookingAt"`);
  }
  if (needs.upcoming) {
    columns.push(Prisma.sql`
      BOOL_OR(
        b.status IN (${BookingStatus.PENDING}, ${BookingStatus.CONFIRMED})
        AND b."scheduledStartsAt" >= ${retentionReference}
      ) AS "hasUpcoming"`);
  }

  return Prisma.sql`
    WITH ${financialCtes}
    booking_stats AS (
      SELECT ${Prisma.join(columns, ",")}
      FROM "Booking" b
      ${needs.revenue ? Prisma.sql`JOIN booking_financials financials ON financials."id" = b."id"` : Prisma.sql``}
      GROUP BY b."clientId"
    )`;
}

async function getOrderedClientPageIds(
  filters: ReturnType<typeof normalizeSearchParams>,
  where: Prisma.ClientWhereInput,
  recentThreshold: Date,
  retentionReference: Date,
  now: Date,
  page: number,
) {
  const skip = (page - 1) * clientPageSize;

  if ((filters.view === "all" || filters.view === "no_contact" || filters.view === "inactive") && (filters.sort === "name" || filters.sort === "created")) {
    const clients = await prisma.client.findMany({
      where,
      orderBy: buildClientOrderBy(filters.sort),
      skip,
      take: clientPageSize,
      select: { id: true },
    });
    return clients.map((client) => client.id);
  }

  const usesAggregateOrder = filters.view !== "upcoming" && filters.view !== "new";
  const needsLastVisit = filters.view === "outreach" || (usesAggregateOrder && (filters.sort === "recent" || filters.sort === "bookings" || filters.sort === "revenue"));
  const needsTotal = usesAggregateOrder && filters.sort === "bookings";
  const needsRevenue = usesAggregateOrder && filters.sort === "revenue";
  const needsNextBooking = filters.view === "upcoming";
  const needsUpcoming = filters.view === "upcoming" || (filters.view === "outreach" && !filters.retention);
  const bookingStatsCte = buildBookingStatsCte(retentionReference, {
    lastVisit: needsLastVisit,
    total: needsTotal,
    revenue: needsRevenue,
    nextBooking: needsNextBooking,
    upcoming: needsUpcoming,
  }, now);
  const sqlWhere = buildClientSqlWhere(filters, recentThreshold, retentionReference);
  const orderBy = filters.view === "upcoming"
    ? Prisma.sql`booking_stats."nextBookingAt" ASC, c."fullName" ASC, c.id ASC`
    : filters.view === "outreach"
      ? Prisma.sql`booking_stats."lastVisitAt" DESC, c.id ASC`
      : filters.view === "new"
        ? Prisma.sql`c."createdAt" DESC, c.id DESC`
          : filters.sort === "recent"
          ? Prisma.sql`booking_stats."lastVisitAt" DESC NULLS LAST, c."createdAt" DESC, c.id DESC`
          : filters.sort === "bookings"
            ? Prisma.sql`COALESCE(booking_stats.total, 0) DESC, booking_stats."lastVisitAt" DESC NULLS LAST, c."fullName" ASC, c.id ASC`
            : Prisma.sql`COALESCE(booking_stats.revenue, 0) DESC, booking_stats."lastVisitAt" DESC NULLS LAST, c."fullName" ASC, c.id ASC`;
  const pageQuery = Prisma.sql`
    ${bookingStatsCte}
    SELECT c.id
    FROM "Client" c
    LEFT JOIN booking_stats ON booking_stats."clientId" = c.id
    ${sqlWhere}
    ORDER BY ${orderBy}
    LIMIT ${clientPageSize} OFFSET ${skip}
  `;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(pageQuery);

  return rows.map((row) => row.id);
}

async function getClientRevenueById(clientIds: string[], now: Date) {
  if (clientIds.length === 0) {
    return new Map<string, number>();
  }

  const bookingStatsCte = buildBookingStatsCte(now, {
    lastVisit: false,
    total: false,
    revenue: true,
    nextBooking: false,
    upcoming: false,
  });
  const rows = await prisma.$queryRaw<Array<{ clientId: string; revenue: number }>>(Prisma.sql`
    ${bookingStatsCte}
    SELECT "clientId", COALESCE(revenue, 0)::int AS revenue
    FROM booking_stats
    WHERE "clientId" IN (${Prisma.join(clientIds.map((id) => Prisma.sql`${id}`), ",")})
  `);

  return new Map(rows.map((row) => [row.clientId, Number(row.revenue ?? 0)]));
}

export function getAdminClientHref(area: AdminArea, clientId: string) {
  return area === "owner"
    ? `/admin/klienti/${clientId}`
    : `/admin/provoz/klienti/${clientId}`;
}

const clientViewDefinitions: Array<{ value: ClientListViewValue; label: string }> = [
  { value: "all", label: "Vše" },
  { value: "upcoming", label: "Přijdou" },
  { value: "outreach", label: "K oslovení" },
  { value: "new", label: "Nové" },
  { value: "no_contact", label: "Bez kontaktu" },
  { value: "inactive", label: "Neaktivní" },
];

function getClientsPath(area: AdminArea) {
  return area === "owner" ? "/admin/klienti" : "/admin/provoz/klienti";
}

function buildClientsHref(area: AdminArea, filters: ReturnType<typeof normalizeSearchParams>, view: ClientListViewValue, retention?: "8_11" | "12_15" | "16_plus", referenceAt?: Date) {
  const params = new URLSearchParams();
  if (filters.query) params.set("query", filters.query);
  if (view !== "all") params.set("view", view);
  if (["all", "no_contact", "inactive"].includes(view) && filters.quick !== "all") params.set("quick", filters.quick);
  if (["all", "no_contact", "inactive"].includes(view) && filters.sort !== "recent") params.set("sort", filters.sort);
  if (view === "outreach" && retention) params.set("retention", retention);
  if (view === "outreach" && referenceAt) params.set("retentionAt", String(referenceAt.getTime()));
  const query = params.toString();
  return query ? `${getClientsPath(area)}?${query}` : getClientsPath(area);
}

function buildViews(area: AdminArea, filters: ReturnType<typeof normalizeSearchParams>, counts: Record<ClientListViewValue, number>, referenceAt: Date) {
  return clientViewDefinitions.map((definition) => ({
    ...definition,
    count: counts[definition.value],
    href: buildClientsHref(area, filters, definition.value, undefined, definition.value === "outreach" ? referenceAt : undefined),
    isActive: filters.view === definition.value,
  }));
}

function buildOutreach(area: AdminArea, filters: ReturnType<typeof normalizeSearchParams>, referenceAt: Date, counts: [number, number, number]) {
  const bands = ([
    ["8_11", "8–11 týdnů"],
    ["12_15", "12–15 týdnů"],
    ["16_plus", "16+ týdnů"],
  ] as const).map(([value, label], index) => ({ value, label, count: counts[index], href: buildClientsHref(area, filters, "outreach", value, referenceAt) }));
  return { totalCount: counts.reduce((total, count) => total + count, 0), referenceAt, bands };
}

function getEmptyState(view: ClientListViewValue) {
  const messages: Record<ClientListViewValue, { title: string; description: string }> = {
    all: { title: "Nenalezeny žádné aktivní klientky.", description: "" },
    upcoming: { title: "Žádná klientka nemá naplánovanou budoucí návštěvu.", description: "" },
    outreach: { title: "Žádná klientka nyní není k oslovení.", description: "" },
    new: { title: "Za posledních 30 dní nebyl vytvořen žádný nový profil.", description: "" },
    no_contact: { title: "Všechny aktivní klientky mají uvedený kontakt.", description: "" },
    inactive: { title: "Nejsou evidované žádné neaktivní klientky.", description: "" },
  };
  return messages[view];
}

type AdminClientCountRow = {
  filteredCount: number;
  allCount: number;
  upcomingCount: number;
  outreachCount: number;
  newCount: number;
  noContactCount: number;
  inactiveCount: number;
  band8: number;
  band12: number;
  band16: number;
};

async function getAdminClientCounts(
  filters: ReturnType<typeof normalizeSearchParams>,
  recentThreshold: Date,
  retentionReference: Date,
) {
  const viewFilters = (view: ClientListViewValue) => ({ ...filters, view, quick: "all" as const, retention: undefined });
  const countFilters = [
    filters,
    viewFilters("all"),
    viewFilters("upcoming"),
    viewFilters("outreach"),
    viewFilters("new"),
    viewFilters("no_contact"),
    viewFilters("inactive"),
    { ...filters, view: "outreach" as const, quick: "all" as const, retention: "8_11" as const },
    { ...filters, view: "outreach" as const, quick: "all" as const, retention: "12_15" as const },
    { ...filters, view: "outreach" as const, quick: "all" as const, retention: "16_plus" as const },
  ];
  const bookingStatsCte = buildBookingStatsCte(retentionReference, {
    lastVisit: true,
    total: false,
    nextBooking: false,
    upcoming: true,
  });
  const [row] = await prisma.$queryRaw<AdminClientCountRow[]>(Prisma.sql`
    ${bookingStatsCte}
    SELECT
      COUNT(*) FILTER (WHERE ${buildClientSqlPredicate(countFilters[0], recentThreshold, retentionReference)})::int AS "filteredCount",
      COUNT(*) FILTER (WHERE ${buildClientSqlPredicate(countFilters[1], recentThreshold, retentionReference)})::int AS "allCount",
      COUNT(*) FILTER (WHERE ${buildClientSqlPredicate(countFilters[2], recentThreshold, retentionReference)})::int AS "upcomingCount",
      COUNT(*) FILTER (WHERE ${buildClientSqlPredicate(countFilters[3], recentThreshold, retentionReference)})::int AS "outreachCount",
      COUNT(*) FILTER (WHERE ${buildClientSqlPredicate(countFilters[4], recentThreshold, retentionReference)})::int AS "newCount",
      COUNT(*) FILTER (WHERE ${buildClientSqlPredicate(countFilters[5], recentThreshold, retentionReference)})::int AS "noContactCount",
      COUNT(*) FILTER (WHERE ${buildClientSqlPredicate(countFilters[6], recentThreshold, retentionReference)})::int AS "inactiveCount",
      COUNT(*) FILTER (WHERE ${buildClientSqlPredicate(countFilters[7], recentThreshold, retentionReference)})::int AS "band8",
      COUNT(*) FILTER (WHERE ${buildClientSqlPredicate(countFilters[8], recentThreshold, retentionReference)})::int AS "band12",
      COUNT(*) FILTER (WHERE ${buildClientSqlPredicate(countFilters[9], recentThreshold, retentionReference)})::int AS "band16"
    FROM "Client" c
    LEFT JOIN booking_stats ON booking_stats."clientId" = c.id
  `);

  return {
    filteredCount: Number(row?.filteredCount ?? 0),
    allCount: Number(row?.allCount ?? 0),
    upcomingCount: Number(row?.upcomingCount ?? 0),
    outreachCount: Number(row?.outreachCount ?? 0),
    newCount: Number(row?.newCount ?? 0),
    noContactCount: Number(row?.noContactCount ?? 0),
    inactiveCount: Number(row?.inactiveCount ?? 0),
    band8: Number(row?.band8 ?? 0),
    band12: Number(row?.band12 ?? 0),
    band16: Number(row?.band16 ?? 0),
  };
}

export async function getAdminClientsPageData(
  area: AdminArea,
  searchParams?: Record<string, string | string[] | undefined>,
) {
  let filters = normalizeSearchParams(searchParams);
  const now = new Date();
  const retentionReference = filters.retentionAt
    ? new Date(Math.min(Number(filters.retentionAt), now.getTime()))
    : now;
  if (filters.view === "outreach") filters = { ...filters, retentionAt: String(retentionReference.getTime()) };
  const recentThreshold = new Date(now);
  recentThreshold.setDate(recentThreshold.getDate() - 30);
  const where = buildClientWhere(filters, recentThreshold, retentionReference);
  const { filteredCount, allCount, upcomingCount, outreachCount, newCount, noContactCount, inactiveCount, band8, band12, band16 } = await getAdminClientCounts(filters, recentThreshold, retentionReference);
  const totalPages = filteredCount === 0 ? 1 : Math.ceil(filteredCount / clientPageSize);
  const page = Math.min(filters.page, totalPages);
  const clientIds = await getOrderedClientPageIds(filters, where, recentThreshold, retentionReference, now, page);
  const revenueByClientId = await getClientRevenueById(clientIds, now);
  const clients = clientIds.length > 0
    ? await prisma.client.findMany({
      where: { id: { in: clientIds } },
      include: {
        _count: {
          select: {
            bookings: {
              where: {
                OR: [
                  { status: BookingStatus.COMPLETED },
                  {
                    status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] },
                    scheduledStartsAt: { gte: now },
                  },
                ],
              },
            },
          },
        },
        bookings: {
          where: {
            status: BookingStatus.COMPLETED,
            scheduledStartsAt: {
              lt: retentionReference,
            },
          },
          orderBy: {
            scheduledStartsAt: "desc",
          },
          take: 1,
          select: {
            scheduledStartsAt: true,
            serviceNameSnapshot: true,
          },
        },
      },
    })
    : [];
  const clientsById = new Map(clients.map((client) => [client.id, client]));
  const pageClients = clientIds.flatMap((id) => {
    const client = clientsById.get(id);
    return client ? [client] : [];
  });
  const futureBookings = pageClients.length
    ? await prisma.booking.findMany({
      where: { clientId: { in: pageClients.map((client) => client.id) }, status: { in: [BookingStatus.PENDING, BookingStatus.CONFIRMED] }, scheduledStartsAt: { gte: now } },
      orderBy: { scheduledStartsAt: "asc" },
      select: { clientId: true, scheduledStartsAt: true, serviceNameSnapshot: true },
    })
    : [];
  const nextBookingByClientId = new Map<string, (typeof futureBookings)[number]>();
  for (const booking of futureBookings) if (!nextBookingByClientId.has(booking.clientId)) nextBookingByClientId.set(booking.clientId, booking);
  const normalizedClients = pageClients.map((client) => ({
      ...client,
      email: client.email ?? "",
      lastVisitAt: client.bookings[0]?.scheduledStartsAt ?? null,
      lastServiceName: client.bookings[0]?.serviceNameSnapshot ?? null,
      nextBooking: nextBookingByClientId.get(client.id) ?? null,
      totalRevenueCzk: revenueByClientId.get(client.id) ?? 0,
      isTestRecord: isTestClientRecord(client.fullName, client.email),
    }));

  return {
    area,
    filters,
    views: buildViews(area, filters, { all: allCount, upcoming: upcomingCount, outreach: outreachCount, new: newCount, no_contact: noContactCount, inactive: inactiveCount }, retentionReference),
    outreach: buildOutreach(area, filters, retentionReference, [band8, band12, band16]),
    emptyState: getEmptyState(filters.view),
    clients: normalizedClients.map((client): AdminClientsListItem => {
      const email = client.email.trim();
      const phone = client.phone?.trim() ?? "";

      return {
        id: client.id,
        href: getAdminClientHref(area, client.id),
        fullName: client.fullName,
        email,
        emailHref: normalizeEmailHref(email),
        phoneDisplay: phone ? formatClientPhoneForDisplay(phone) : "",
        phoneHref: buildClientPhoneHref(phone),
        isActive: client.isActive,
        totalBookings: client._count.bookings,
        totalRevenueCzk: client.totalRevenueCzk,
        lastVisitLabel: client.lastVisitAt ? formatDateLabel(client.lastVisitAt) : "Bez návštěvy",
        lastServiceName: client.lastServiceName,
        weeksWithoutVisit: getWeeksWithoutVisit(client.lastVisitAt, retentionReference),
        nextBookingLabel: client.nextBooking
          ? `${formatDateLabel(client.nextBooking.scheduledStartsAt)} · ${client.nextBooking.serviceNameSnapshot}`
          : "Bez další rezervace",
        hasNote: Boolean(client.internalNote?.trim()),
        isTestRecord: client.isTestRecord,
      };
    }),
    retentionReference,
    pagination: {
      page,
      pageSize: clientPageSize,
      totalCount: filteredCount,
      totalPages,
      firstItemNumber: filteredCount === 0 ? 0 : (page - 1) * clientPageSize + 1,
      lastItemNumber: (page - 1) * clientPageSize + pageClients.length,
      hasPreviousPage: page > 1,
      hasNextPage: page < totalPages,
    },
    currentPath: area === "owner" ? "/admin/klienti" : "/admin/provoz/klienti",
  };
}


function isTestClientRecord(fullName: string, email: string | null) {
  const normalizedName = fullName.toLocaleLowerCase("cs-CZ");
  const normalizedEmail = (email ?? "").toLocaleLowerCase("cs-CZ");

  return normalizedEmail.endsWith("@example.com")
    || normalizedName.includes("voucher klientka")
    || normalizedName.includes("kolize")
    || normalizedEmail.includes("booking-voucher")
    || normalizedEmail.includes("client-collision");
}

export type AdminClientDetailData = {
  id: string;
  updatedAt: string;
  area: AdminArea;
  fullName: string;
  email: string;
  emailValue: string;
  emailHref: string | null;
  phone: string;
  phoneValue: string;
  phoneHref: string | null;
  isActive: boolean;
  isMerged: boolean;
  mergedTargetHref: string | null;
  statusLabel: string;
  createdAtLabel: string;
  updatedAtLabel: string;
  lastBookedAtLabel: string;
  nextBookingLabel: string;
  totalBookings: number;
  completedBookings: number;
  cancelledBookings: number;
  noShowBookings: number;
  upcomingBookings: number;
  favoriteServiceName: string;
  crmSummary: ClientCrmSummary;
  internalNote: string;
  bookings: Array<{
    id: string;
    serviceName: string;
    status: BookingStatus;
    statusLabel: string;
    sourceLabel: string;
    scheduledAtLabel: string;
    notes: Array<{
      label: "Klientka" | "Interně";
      value: string;
    }>;
    href: string;
  }>;
};

function buildClientVisitNotes(booking: {
  clientNote: string | null;
  internalNote: string | null;
}) {
  const notes: AdminClientDetailData["bookings"][number]["notes"] = [];

  if (booking.clientNote?.trim()) {
    notes.push({
      label: "Klientka",
      value: booking.clientNote.trim(),
    });
  }

  if (booking.internalNote?.trim()) {
    notes.push({
      label: "Interně",
      value: booking.internalNote.trim(),
    });
  }

  return notes;
}

export async function getAdminClientDetailData(
  area: AdminArea,
  clientId: string,
): Promise<AdminClientDetailData | null> {
  const now = new Date();

  const [
    client,
    nextBooking,
    lastCompletedBooking,
    completedBookings,
    cancelledBookings,
    noShowBookings,
    upcomingBookings,
    favoriteService,
    crmBookings,
  ] =
    await Promise.all([
      prisma.client.findUnique({
        where: { id: clientId },
        include: {
          _count: {
            select: {
              bookings: true,
            },
          },
          bookings: {
            orderBy: { scheduledStartsAt: "desc" },
            take: 10,
            select: {
              id: true,
              serviceNameSnapshot: true,
              status: true,
              source: true,
              scheduledStartsAt: true,
              scheduledEndsAt: true,
              clientNote: true,
              internalNote: true,
            },
          },
        },
      }),
      prisma.booking.findFirst({
        where: {
          clientId,
          status: {
            in: [BookingStatus.PENDING, BookingStatus.CONFIRMED],
          },
          scheduledStartsAt: {
            gte: now,
          },
        },
        orderBy: { scheduledStartsAt: "asc" },
        select: {
          scheduledStartsAt: true,
          scheduledEndsAt: true,
        },
      }),
      prisma.booking.findFirst({
        where: {
          clientId,
          status: BookingStatus.COMPLETED,
        },
        orderBy: { scheduledStartsAt: "desc" },
        select: {
          scheduledStartsAt: true,
        },
      }),
      prisma.booking.count({
        where: {
          clientId,
          status: BookingStatus.COMPLETED,
        },
      }),
      prisma.booking.count({
        where: {
          clientId,
          status: BookingStatus.CANCELLED,
        },
      }),
      prisma.booking.count({
        where: {
          clientId,
          status: BookingStatus.NO_SHOW,
        },
      }),
      prisma.booking.count({
        where: {
          clientId,
          status: {
            in: [BookingStatus.PENDING, BookingStatus.CONFIRMED],
          },
          scheduledStartsAt: {
            gte: now,
          },
        },
      }),
      prisma.booking.groupBy({
        by: ["serviceNameSnapshot"],
        where: {
          clientId,
        },
        _count: {
          serviceNameSnapshot: true,
        },
        orderBy: {
          _count: {
            serviceNameSnapshot: "desc",
          },
        },
        take: 1,
      }),
      prisma.booking.findMany({
        where: {
          clientId,
        },
        select: {
          id: true,
          status: true,
          serviceNameSnapshot: true,
          servicePriceFromCzk: true,
          finalPriceCzk: true,
          scheduledStartsAt: true,
          scheduledEndsAt: true,
          serviceId: true,
          service: { select: { priceFromCzk: true } },
          voucherRedemptions: {
            select: {
              amountCzk: true,
              serviceId: true,
              voucher: { select: { type: true } },
            },
          },
          payments: {
            select: {
              amountCzk: true,
              status: true,
            },
          },
        },
      }),
    ]);

  if (!client) {
    return null;
  }

  const normalizedPhone = buildClientPhoneHref(client.phone);
  const normalizedEmail = normalizeEmailHref(client.email);
  const emailValue = client.email ?? "";
  const phoneValue = client.phone ? formatClientPhoneForDisplay(client.phone) : "";
  const isMerged = isMergedClientProfile(client);
  const mergedTargetId = mergedClientTargetId(client);
  const auditIndex = client.internalNote?.indexOf(CLIENT_MERGE_AUDIT_MARKER) ?? -1;

  return {
    id: client.id,
    updatedAt: client.updatedAt.toISOString(),
    area,
    fullName: client.fullName,
    email: emailValue || "Bez e-mailu",
    emailValue,
    emailHref: normalizedEmail,
    phone: client.phone ? formatClientPhoneForDisplay(client.phone) : "Telefon není vyplněný",
    phoneValue,
    phoneHref: normalizedPhone,
    isActive: client.isActive,
    isMerged,
    mergedTargetHref: mergedTargetId ? `${area === "owner" ? "/admin/klienti" : "/admin/provoz/klienti"}/${encodeURIComponent(mergedTargetId)}` : null,
    statusLabel: client.isActive ? "Aktivní" : "Neaktivní",
    createdAtLabel: formatDateTimeLabel(client.createdAt),
    updatedAtLabel: formatDateTimeLabel(client.updatedAt),
    lastBookedAtLabel: formatDateLabel(lastCompletedBooking?.scheduledStartsAt),
    nextBookingLabel: nextBooking
      ? formatBookingDateLabel(nextBooking.scheduledStartsAt, nextBooking.scheduledEndsAt)
      : "Bez budoucího termínu",
    totalBookings: client._count.bookings,
    completedBookings,
    cancelledBookings,
    noShowBookings,
    upcomingBookings,
    favoriteServiceName: favoriteService[0]?.serviceNameSnapshot ?? "Zatím bez historie",
    crmSummary: getClientCrmSummary(crmBookings, { now }),
    internalNote: auditIndex >= 0 ? (client.internalNote ?? "").slice(0, auditIndex).trimEnd() : client.internalNote ?? "",
    bookings: client.bookings.map((booking) => ({
      id: booking.id,
      serviceName: booking.serviceNameSnapshot,
      status: booking.status,
      statusLabel: getBookingStatusLabel(booking.status),
      sourceLabel: getBookingSourceLabel(booking.source),
      scheduledAtLabel: formatBookingDateLabel(booking.scheduledStartsAt, booking.scheduledEndsAt),
      notes: buildClientVisitNotes(booking),
      href: getAdminBookingHref(area, booking.id),
    })),
  };
}

function normalizeEmailHref(email: string | null) {
  const normalized = email?.trim() ?? "";

  return normalized.length > 0 ? `mailto:${normalized}` : null;
}
