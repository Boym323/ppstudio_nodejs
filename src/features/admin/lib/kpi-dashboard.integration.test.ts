import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { BookingPaymentMethod, BookingPaymentStatus, BookingStatus, VoucherType } from "@/generated/prisma/browser";

import { getKpiDateRanges } from "./kpi-date-range";

process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";

const dbTest = process.env.RUN_DB_INTEGRATION_TESTS === "1" ? test : test.skip;

dbTest("KPI finanční agregace ignoruje stornované platby a rozliší hodnotový i službový voucher", async () => {
  const [{ prisma }, { getKpiPeriodAggregates, getKpiDashboardData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./kpi-dashboard"),
  ]);
  const suffix = randomUUID().slice(0, 8);
  const scheduledStartsAt = new Date("2099-05-10T10:00:00.000Z");
  const cancelledStartsAt = new Date("2099-05-10T12:00:00.000Z");
  const serviceVoucherStartsAt = new Date("2099-05-10T14:00:00.000Z");
  const bookingIds: string[] = [];
  const paymentBookingIds: string[] = [];
  const redemptionBookingIds: string[] = [];
  const voucherIds: string[] = [];
  let categoryId = "";
  let serviceId = "";
  let clientId = "";
  const slotIds: string[] = [];

  try {
    const category = await prisma.serviceCategory.create({
      data: { name: `KPI kategorie ${suffix}`, slug: `kpi-kategorie-${suffix}` },
      select: { id: true },
    });
    categoryId = category.id;

    const service = await prisma.service.create({
      data: {
        categoryId,
        name: `KPI služba ${suffix}`,
        slug: `kpi-sluzba-${suffix}`,
        durationMinutes: 60,
        priceFromCzk: 1400,
      },
      select: { id: true },
    });
    serviceId = service.id;

    const client = await prisma.client.create({
      data: { fullName: `KPI klientka ${suffix}`, email: `kpi-${suffix}@example.test` },
      select: { id: true },
    });
    clientId = client.id;

    for (const startsAt of [scheduledStartsAt, cancelledStartsAt, serviceVoucherStartsAt]) {
      const slot = await prisma.availabilitySlot.create({
        data: {
          startsAt,
          endsAt: new Date(startsAt.getTime() + 60 * 60 * 1000),
          status: "ARCHIVED",
          publishedAt: startsAt === cancelledStartsAt ? null : new Date(startsAt.getTime() - 86_400_000),
        },
        select: { id: true },
      });
      slotIds.push(slot.id);
    }

    const booking = await prisma.booking.create({
      data: {
        clientId,
        slotId: slotIds[0]!,
        serviceId,
        status: BookingStatus.COMPLETED,
        clientNameSnapshot: `KPI klientka ${suffix}`,
        clientEmailSnapshot: `kpi-${suffix}@example.test`,
        serviceNameSnapshot: `KPI služba ${suffix}`,
        serviceDurationMinutes: 60,
        servicePriceFromCzk: 1400,
        finalPriceCzk: 2000,
        scheduledStartsAt,
        scheduledEndsAt: new Date(scheduledStartsAt.getTime() + 60 * 60 * 1000),
      },
      select: { id: true },
    });
    bookingIds.push(booking.id);
    paymentBookingIds.push(booking.id);
    redemptionBookingIds.push(booking.id);

    const serviceVoucherBooking = await prisma.booking.create({
      data: {
        clientId,
        slotId: slotIds[2]!,
        serviceId,
        status: BookingStatus.COMPLETED,
        clientNameSnapshot: `KPI klientka ${suffix}`,
        clientEmailSnapshot: `kpi-${suffix}@example.test`,
        serviceNameSnapshot: `KPI služba ${suffix}`,
        serviceDurationMinutes: 60,
        servicePriceFromCzk: 1400,
        finalPriceCzk: 1400,
        scheduledStartsAt: serviceVoucherStartsAt,
        scheduledEndsAt: new Date(serviceVoucherStartsAt.getTime() + 60 * 60 * 1000),
      },
      select: { id: true },
    });
    bookingIds.push(serviceVoucherBooking.id);
    redemptionBookingIds.push(serviceVoucherBooking.id);

    const cancelledBooking = await prisma.booking.create({
      data: {
        clientId,
        slotId: slotIds[1]!,
        serviceId,
        status: BookingStatus.CANCELLED,
        clientNameSnapshot: `KPI klientka ${suffix}`,
        clientEmailSnapshot: `kpi-${suffix}@example.test`,
        serviceNameSnapshot: `KPI služba ${suffix}`,
        serviceDurationMinutes: 60,
        servicePriceFromCzk: 500,
        finalPriceCzk: 500,
        scheduledStartsAt: cancelledStartsAt,
        scheduledEndsAt: new Date(cancelledStartsAt.getTime() + 60 * 60 * 1000),
      },
      select: { id: true },
    });
    bookingIds.push(cancelledBooking.id);

    const valueVoucher = await prisma.voucher.create({
      data: {
        code: `KPI-VALUE-${suffix}`,
        type: VoucherType.VALUE,
        status: "ACTIVE",
        issuedAt: scheduledStartsAt,
        originalValueCzk: 2000,
        remainingValueCzk: 400,
      },
      select: { id: true },
    });
    voucherIds.push(valueVoucher.id);

    const serviceVoucher = await prisma.voucher.create({
      data: {
        code: `KPI-SERVICE-${suffix}`,
        type: VoucherType.SERVICE,
        status: "REDEEMED",
        issuedAt: scheduledStartsAt,
        serviceId,
        serviceNameSnapshot: `KPI služba ${suffix}`,
        originalValueCzk: 1200,
        servicePriceSnapshotCzk: 1200,
        remainingValueCzk: null,
      },
      select: { id: true },
    });
    voucherIds.push(serviceVoucher.id);

    await prisma.bookingPayment.createMany({
      data: [
        { bookingId: booking.id, amountCzk: 300, method: BookingPaymentMethod.CASH, status: BookingPaymentStatus.ACTIVE },
        { bookingId: booking.id, amountCzk: 900, method: BookingPaymentMethod.CASH, status: BookingPaymentStatus.VOIDED, voidedAt: new Date("2099-05-10T11:00:00.000Z") },
      ],
    });

    await prisma.voucherRedemption.createMany({
      data: [
        { voucherId: valueVoucher.id, bookingId: booking.id, amountCzk: 1600, redeemedAt: scheduledStartsAt },
        { voucherId: serviceVoucher.id, bookingId: serviceVoucherBooking.id, amountCzk: 1200, serviceId, redeemedAt: serviceVoucherStartsAt },
      ],
    });

    const { current, previous } = getKpiDateRanges(
      { period: "custom", dateFrom: "2099-05-10", dateTo: "2099-05-10" },
      new Date("2099-05-20T10:00:00.000Z"),
    );
    const aggregates = await getKpiPeriodAggregates(previous, current, current.end);

    assert.deepEqual(aggregates.current, { completedCount: 2, revenue: 3400, outstanding: 100, directCzk: 300, voucherCzk: 3000 });
    assert.deepEqual(aggregates.previous, { completedCount: 0, revenue: 0, outstanding: 0, directCzk: 0, voucherCzk: 0 });
    const dashboard = await getKpiDashboardData("owner", {
      period: "custom", dateFrom: "2099-05-10", dateTo: "2099-05-10",
    });
    assert.equal(dashboard.bookingSeries[0].cancelled, dashboard.metrics.cancellations.value);
    assert.equal(dashboard.metrics.cancellations.value, 0);
    const total = dashboard.vouchers.find((row) => row.group === "total");
    assert.equal(total?.issuedCzk, 3200);
    assert.equal(total?.redeemedCzk, 2800);
    assert.equal(total?.redeemedCount, 2);
    assert.equal(dashboard.vouchers.find((row) => row.group === "SERVICE")?.issuedCzk, 1200);
  } finally {
    if (redemptionBookingIds.length > 0) {
      await prisma.voucherRedemption.deleteMany({ where: { bookingId: { in: redemptionBookingIds } } });
    }
    if (paymentBookingIds.length > 0) {
      await prisma.bookingPayment.deleteMany({ where: { bookingId: { in: paymentBookingIds } } });
    }
    if (bookingIds.length > 0) {
      await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
    }
    if (voucherIds.length > 0) {
      await prisma.voucher.deleteMany({ where: { id: { in: voucherIds } } });
    }
    if (slotIds.length > 0) {
      await prisma.availabilitySlot.deleteMany({ where: { id: { in: slotIds } } });
    }
    if (clientId) await prisma.client.delete({ where: { id: clientId } });
    if (serviceId) await prisma.service.delete({ where: { id: serviceId } });
    if (categoryId) await prisma.serviceCategory.delete({ where: { id: categoryId } });
  }
});
