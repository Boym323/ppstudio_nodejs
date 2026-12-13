import {
  AvailabilitySlotServiceRestrictionMode,
  AvailabilitySlotStatus,
  type Prisma,
} from "@/generated/prisma/client";

import { prisma } from "@/lib/prisma";

import { roundUpToQuarterHour } from "./booking-cleanup";
import { loadAutoLunchPolicySnapshot } from "./booking-auto-lunch-policy";
import {
  getNextCalendarDate,
  getPragueLocalDate,
  resolvePragueLocalDateTime,
} from "./booking-local-time";
import {
  buildMergedAvailabilityCatalogSlots,
  type BookingAvailabilityCatalogSlot,
} from "./booking-slot-availability";
import { ACTIVE_BOOKING_STATUSES } from "./booking-availability-shared";

export type BookingAvailabilityCatalog = {
  services: Array<{
    id: string;
    categoryName: string;
    name: string;
    slug: string;
    shortDescription: string | null;
    durationMinutes: number;
    cleanupBlockMinutes: number;
    priceFromCzk: number | null;
  }>;
  slots: BookingAvailabilityCatalogSlot[];
  scheduleOptimization: {
    globalAutoLunchEnabled: boolean;
    dayLunchModes: Record<string, "AUTO" | "OFF">;
    publishedAvailability: Array<{
      startsAt: string;
      endsAt: string;
    }>;
    bookedIntervals: Array<{
      startsAt: string;
      endsAt: string;
    }>;
    serviceBlockOptions?: Array<{
      id: string;
      durationMinutes: number;
      cleanupBlockMinutes: number;
    }>;
    supportsServiceAwareOrphans?: boolean;
  };
};

export type BookingAvailabilityCatalogOptions = {
  includeServices: boolean;
  excludeBookingId?: string;
  bookingWindowStart: Date;
  bookingWindowEnd: Date;
  availabilitySlotStatus: AvailabilitySlotStatus;
  serviceWhere: Prisma.ServiceWhereInput;
};

export async function getBookingAvailabilityCatalog({
  includeServices,
  excludeBookingId,
  bookingWindowStart,
  bookingWindowEnd,
  availabilitySlotStatus,
  serviceWhere,
}: BookingAvailabilityCatalogOptions): Promise<BookingAvailabilityCatalog> {
  const optimizationStartLocalDate = getPragueLocalDate(bookingWindowStart);
  const optimizationEndLocalDate = getPragueLocalDate(bookingWindowEnd);
  const optimizationRangeStart = resolvePragueLocalDateTime(optimizationStartLocalDate, "00:00");
  const optimizationRangeEndLocalDate = getNextCalendarDate(optimizationEndLocalDate);
  const optimizationRangeEnd = optimizationRangeEndLocalDate
    ? resolvePragueLocalDateTime(optimizationRangeEndLocalDate, "00:00")
    : null;

  const [services, slots, scheduleOptimizationSlots, optimizationBookings, cleanupAggregate, rescheduledBooking] = await Promise.all([
    includeServices
      ? prisma.service.findMany({
          where: serviceWhere,
          orderBy: [{ category: { sortOrder: "asc" } }, { sortOrder: "asc" }, { name: "asc" }],
          select: {
            id: true,
            name: true,
            publicName: true,
            slug: true,
            publicIntro: true,
            durationMinutes: true,
            cleanupMinutes: true,
            priceFromCzk: true,
            category: { select: { name: true } },
          },
        })
      : Promise.resolve([]),
    prisma.availabilitySlot.findMany({
      where: {
        status: availabilitySlotStatus,
        startsAt: { lt: bookingWindowEnd },
        endsAt: { gt: bookingWindowStart },
      },
      orderBy: [{ startsAt: "asc" }],
      select: {
        id: true,
        startsAt: true,
        endsAt: true,
        publicNote: true,
        capacity: true,
        serviceRestrictionMode: true,
        allowedServices: { select: { serviceId: true } },
      },
    }),
    optimizationRangeStart && optimizationRangeEnd
      ? prisma.availabilitySlot.findMany({
          where: {
            status: AvailabilitySlotStatus.PUBLISHED,
            startsAt: { lt: optimizationRangeEnd },
            endsAt: { gt: optimizationRangeStart },
          },
          orderBy: [{ startsAt: "asc" }],
          select: { startsAt: true, endsAt: true },
        })
      : Promise.resolve([]),
    optimizationRangeStart && optimizationRangeEnd
      ? prisma.booking.findMany({
          where: {
            id: excludeBookingId ? { not: excludeBookingId } : undefined,
            status: { in: [...ACTIVE_BOOKING_STATUSES] },
            scheduledStartsAt: { lt: optimizationRangeEnd },
            OR: [
              { blockedUntil: { gt: optimizationRangeStart } },
              { blockedUntil: null, scheduledEndsAt: { gt: optimizationRangeStart } },
            ],
          },
          select: { scheduledStartsAt: true, scheduledEndsAt: true, blockedUntil: true },
        })
      : Promise.resolve([]),
    prisma.service.aggregate({ where: serviceWhere, _max: { cleanupMinutes: true } }),
    excludeBookingId
      ? prisma.booking.findUnique({
          where: { id: excludeBookingId },
          select: { cleanupBlockMinutes: true },
        })
      : Promise.resolve(null),
  ]);

  const bookingLookaheadMinutes = Math.max(
    roundUpToQuarterHour(cleanupAggregate._max.cleanupMinutes ?? 0),
    rescheduledBooking?.cleanupBlockMinutes ?? 0,
  );
  // The horizon limits starts. The service can use the entire loaded slot,
  // and its cleanup can extend beyond the slot.
  const latestSlotEnd = slots.reduce(
    (latest, slot) => Math.max(latest, slot.endsAt.getTime()),
    bookingWindowStart.getTime(),
  );
  const bookingConflictWindowEnd = new Date(latestSlotEnd + bookingLookaheadMinutes * 60 * 1000);
  const [blockingSlots, bookings] = slots.length === 0 ? [[], []] : await Promise.all([
    prisma.availabilitySlot.findMany({
      where: {
        status: AvailabilitySlotStatus.DRAFT,
        startsAt: { lt: bookingConflictWindowEnd },
        endsAt: { gt: bookingWindowStart },
        ...(excludeBookingId ? { NOT: { bookings: { some: { id: excludeBookingId } } } } : {}),
      },
      select: { startsAt: true, endsAt: true },
    }),
    prisma.booking.findMany({
      where: {
        id: excludeBookingId ? { not: excludeBookingId } : undefined,
        status: { in: [...ACTIVE_BOOKING_STATUSES] },
        scheduledStartsAt: { lt: bookingConflictWindowEnd },
        OR: [
          { blockedUntil: { gt: bookingWindowStart } },
          { blockedUntil: null, scheduledEndsAt: { gt: bookingWindowStart } },
        ],
      },
      select: { scheduledStartsAt: true, scheduledEndsAt: true, blockedUntil: true },
    }),
  ]);
  const bookedIntervals = optimizationBookings.map((booking) => ({
    startsAt: booking.scheduledStartsAt.toISOString(),
    endsAt: (booking.blockedUntil ?? booking.scheduledEndsAt).toISOString(),
  }));
  const autoLunchPolicy = await loadAutoLunchPolicySnapshot(
    prisma,
    scheduleOptimizationSlots.map((slot) => getPragueLocalDate(slot.startsAt)),
  );

  return {
    services: services.flatMap((service) => service.category ? [{
      id: service.id,
      categoryName: service.category.name,
      name: service.publicName || service.name,
      slug: service.slug,
      shortDescription: service.publicIntro,
      durationMinutes: service.durationMinutes,
      cleanupBlockMinutes: roundUpToQuarterHour(service.cleanupMinutes),
      priceFromCzk: service.priceFromCzk,
    }] : []),
    slots: buildMergedAvailabilityCatalogSlots(
      slots.map((slot) => ({
        id: slot.id,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        publicNote: slot.publicNote,
        capacity: slot.capacity,
        serviceRestrictionMode: slot.serviceRestrictionMode,
        allowedServiceIds: slot.allowedServices.map((allowedService) => allowedService.serviceId),
      })),
      bookings.map((booking) => ({
        startsAt: booking.scheduledStartsAt,
        endsAt: booking.blockedUntil ?? booking.scheduledEndsAt,
      })),
      bookingLookaheadMinutes,
      blockingSlots,
    ).map((slot) => ({
      ...slot,
      bookingWindowStart: bookingWindowStart.toISOString(),
      bookingWindowEnd: bookingWindowEnd.toISOString(),
    })),
    scheduleOptimization: {
      ...autoLunchPolicy,
      publishedAvailability: scheduleOptimizationSlots.map((slot) => ({
        startsAt: slot.startsAt.toISOString(),
        endsAt: slot.endsAt.toISOString(),
      })),
      bookedIntervals,
      serviceBlockOptions: services.map((service) => ({
        id: service.id,
        durationMinutes: service.durationMinutes,
        cleanupBlockMinutes: roundUpToQuarterHour(service.cleanupMinutes),
      })),
      supportsServiceAwareOrphans: slots.every(
        (slot) => slot.serviceRestrictionMode === AvailabilitySlotServiceRestrictionMode.ANY,
      ),
    },
  };
}
