import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach, before, describe } from "node:test";

import {
  AdminRole,
  AvailabilitySlotStatus,
  BookingSource,
  BookingStatus,
  VoucherStatus,
  VoucherType,
} from "@/generated/prisma/browser";

process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.ADMIN_OWNER_PASSWORD ??= "change-me-owner";
process.env.ADMIN_STAFF_EMAIL ??= "staff@example.com";
process.env.ADMIN_STAFF_PASSWORD ??= "change-me-staff";
process.env.EMAIL_DELIVERY_MODE ??= "log";

const dbTest = process.env.RUN_DB_INTEGRATION_TESTS === "1" ? test : test.skip;

type TestContext = {
  actorUserId: string;
  categoryId: string;
  serviceId: string;
  otherServiceId: string;
  clientId: string;
  slotIds: string[];
  bookingIds: string[];
};

let seed: TestContext | null = null;
const baseVoucherMeta = {
  templateKey: "classic-v1",
  purchaserName: undefined,
  recipientName: undefined,
  message: undefined,
  internalNote: undefined,
};

async function findIsolatedVoucherWindow(
  prisma: Awaited<typeof import("@/lib/prisma")>["prisma"],
  seedValue: string,
  durationMinutes: number,
  stepMinutes = 90,
) {
  const daySeed = Number.parseInt(seedValue.slice(0, 4), 16);
  const hourSeed = Number.parseInt(seedValue.slice(4, 6), 16);

  for (let dayStep = 0; dayStep < 60; dayStep += 1) {
    const dayOffset = 14 + ((daySeed + dayStep) % 60);
    const startsAt = new Date();
    startsAt.setUTCSeconds(0, 0);
    startsAt.setUTCDate(startsAt.getUTCDate() + dayOffset);
    startsAt.setUTCHours(8 + (hourSeed % 8), 0, 0, 0);
    const endsAt = new Date(startsAt.getTime() + durationMinutes * 60 * 1000);
    const nextCandidateAt = new Date(startsAt.getTime() + stepMinutes * 60 * 1000);

    const overlappingSlots = await prisma.availabilitySlot.count({
      where: {
        startsAt: { lt: nextCandidateAt },
        endsAt: { gt: startsAt },
      },
    });

    if (overlappingSlots === 0) {
      return { startsAt, endsAt };
    }
  }

  throw new Error("Nepodařilo se najít izolované okno pro voucher integrační test.");
}

async function loadModules() {
  const [
    { prisma },
    voucherCodeModule,
    voucherActionsModule,
    voucherValidationModule,
    voucherRedemptionModule,
    adminBookingModule,
  ] = await Promise.all([
    import("@/lib/prisma"),
    import("./voucher-code"),
    import("@/features/vouchers/lib/voucher-management"),
    import("./voucher-validation"),
    import("./voucher-redemption"),
    import("@/features/admin/lib/admin-booking"),
  ]);

  return {
    prisma,
    normalizeVoucherCode: voucherCodeModule.normalizeVoucherCode,
    createVoucher: voucherActionsModule.createVoucher,
    VoucherManagementError: voucherActionsModule.VoucherManagementError,
    voucherManagementErrorCodes: voucherActionsModule.voucherManagementErrorCodes,
    validateVoucherForBookingInput: voucherValidationModule.validateVoucherForBookingInput,
    redeemVoucherForBooking: voucherRedemptionModule.redeemVoucherForBooking,
    VoucherRedemptionError: voucherRedemptionModule.VoucherRedemptionError,
    voucherRedemptionErrorCodes: voucherRedemptionModule.voucherRedemptionErrorCodes,
    getAdminBookingDetailData: adminBookingModule.getAdminBookingDetailData,
    applyAdminBookingStatusChange: adminBookingModule.applyAdminBookingStatusChange,
  };
}

async function createSeed(): Promise<TestContext> {
  const { prisma } = await loadModules();
  const suffix = randomUUID().slice(0, 8);
  const { startsAt, endsAt } = await findIsolatedVoucherWindow(prisma, suffix, 60);

  const actor = await prisma.adminUser.create({
    data: {
      email: `voucher-${suffix}@example.com`,
      name: "Voucher Tester",
      role: AdminRole.OWNER,
    },
  });
  const category = await prisma.serviceCategory.create({
    data: {
      name: `Voucher kategorie ${suffix}`,
      slug: `voucher-kategorie-${suffix}`,
    },
  });
  const [service, otherService] = await Promise.all([
    prisma.service.create({
      data: {
        categoryId: category.id,
        name: "Lash lifting",
        publicName: "Lash lifting public",
        slug: `voucher-lash-${suffix}`,
        durationMinutes: 60,
        priceFromCzk: 1200,
      },
    }),
    prisma.service.create({
      data: {
        categoryId: category.id,
        name: "Obočí",
        publicName: "Úprava obočí",
        slug: `voucher-brow-${suffix}`,
        durationMinutes: 45,
        priceFromCzk: 900,
      },
    }),
  ]);
  const client = await prisma.client.create({
    data: {
      fullName: "Jana Voucherová",
      email: `jana-voucher-${suffix}@example.com`,
      phone: "+420777111222",
    },
  });

  const slots = await Promise.all(
    [0, 1, 2, 3].map((index) =>
      prisma.availabilitySlot.create({
        data: {
          startsAt: new Date(startsAt.getTime() + index * 90 * 60 * 1000),
          endsAt: new Date(endsAt.getTime() + index * 90 * 60 * 1000),
          status: AvailabilitySlotStatus.PUBLISHED,
          publishedAt: new Date(startsAt.getTime() - 24 * 60 * 60 * 1000),
        },
      }),
    ),
  );

  const bookings = await Promise.all(
    slots.map((slot, index) =>
      prisma.booking.create({
        data: {
          clientId: client.id,
          slotId: slot.id,
          serviceId: service.id,
          source: BookingSource.WEB,
          status: BookingStatus.COMPLETED,
          clientNameSnapshot: client.fullName,
          clientEmailSnapshot: client.email ?? "",
          clientPhoneSnapshot: client.phone,
          serviceNameSnapshot: service.publicName ?? service.name,
          serviceDurationMinutes: service.durationMinutes,
          servicePriceFromCzk: service.priceFromCzk,
          scheduledStartsAt: slot.startsAt,
          scheduledEndsAt: slot.endsAt,
          internalNote: `voucher-test-${index}`,
        },
      }),
    ),
  );

  return {
    actorUserId: actor.id,
    categoryId: category.id,
    serviceId: service.id,
    otherServiceId: otherService.id,
    clientId: client.id,
    slotIds: slots.map((slot) => slot.id),
    bookingIds: bookings.map((booking) => booking.id),
  };
}

async function cleanupSeed(context: TestContext) {
  const { prisma } = await loadModules();

  const clientBookings = await prisma.booking.findMany({
    where: { clientId: context.clientId },
    select: { id: true },
  });
  const bookingIds = [...new Set([
    ...context.bookingIds,
    ...clientBookings.map((booking) => booking.id),
  ])];

  await prisma.voucherRedemption.deleteMany({
    where: {
      OR: [
        { bookingId: { in: bookingIds } },
        { redeemedByUserId: context.actorUserId },
      ],
    },
  });
  await prisma.voucher.deleteMany({ where: { createdByUserId: context.actorUserId } });
  await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
  await prisma.availabilitySlot.deleteMany({ where: { id: { in: context.slotIds } } });
  await prisma.client.deleteMany({ where: { id: context.clientId } });
  await prisma.service.deleteMany({ where: { id: { in: [context.serviceId, context.otherServiceId] } } });
  await prisma.serviceCategory.deleteMany({ where: { id: context.categoryId } });
  await prisma.adminUser.deleteMany({ where: { id: context.actorUserId } });
}

before(async () => {
  if (process.env.RUN_DB_INTEGRATION_TESTS === "1") {
    seed = await createSeed();
  }
});

afterEach(async () => {
  if (seed) {
    const { prisma } = await loadModules();

    await prisma.voucherRedemption.deleteMany({
      where: {
        OR: [
          { bookingId: { in: seed.bookingIds } },
          { redeemedByUserId: seed.actorUserId },
        ],
      },
    });
  }
});

after(async () => {
  if (seed) {
    await cleanupSeed(seed);
  }
});

describe("voucher domain", () => {
  test("normalizuje kódy voucherů", async () => {
    const { normalizeVoucherCode } = await loadModules();

    assert.equal(normalizeVoucherCode(" pp–2026 – a7k9x2 "), "PP-2026-A7K9X2");
  });

  dbTest("ordinary createVoucher zvládne 2-way a 12-way souběh bez raw Prisma chyby", async () => {
    assert.ok(seed);
    const context = seed;
    const { prisma, createVoucher, VoucherManagementError, voucherManagementErrorCodes } = await loadModules();

    for (const requestCount of [2, 12]) {
      const results = await Promise.allSettled(
        Array.from({ length: requestCount }, () => createVoucher({
          type: VoucherType.VALUE,
          ...baseVoucherMeta,
          originalValueCzk: 1500,
        }, context.actorUserId)),
      );
      const successful = results
        .filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof createVoucher>>> => result.status === "fulfilled")
        .map((result) => result.value);
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      const controlledFailures = failures.filter(
        (failure) => failure.reason instanceof VoucherManagementError
          && failure.reason.code === voucherManagementErrorCodes.transientConflict,
      );
      const rawFailures = failures.filter(
        (failure) => !(failure.reason instanceof VoucherManagementError),
      );

      assert.equal(rawFailures.length, 0, rawFailures.map((failure) => String(failure.reason)).join("\n"));
      assert.equal(successful.length + controlledFailures.length, requestCount);
      assert.equal(new Set(successful.map((voucher) => voucher.code)).size, successful.length);

      const persisted = await prisma.voucher.findMany({
        where: { id: { in: successful.map((voucher) => voucher.id) } },
        select: { id: true, code: true },
      });
      assert.equal(persisted.length, successful.length);
      assert.equal(new Set(persisted.map((voucher) => voucher.code)).size, persisted.length);

      console.info("Ordinary voucher concurrency", {
        requestCount,
        success: successful.length,
        controlledFailures: controlledFailures.length,
        rawFailures: rawFailures.length,
      });
    }
  });

  dbTest("createVoucher vrátí stejný výsledek při souběžném retry stejného idempotentního požadavku", async () => {
    assert.ok(seed);
    const context = seed;
    const { prisma, createVoucher } = await loadModules();
    const createRequestKey = randomUUID();
    const input = {
      type: VoucherType.VALUE,
      ...baseVoucherMeta,
      originalValueCzk: 1700,
    };

    const results = await Promise.all([
      createVoucher(input, context.actorUserId, createRequestKey),
      createVoucher(input, context.actorUserId, createRequestKey),
      createVoucher(input, context.actorUserId, createRequestKey),
    ]);

    assert.equal(new Set(results.map((voucher) => voucher.id)).size, 1);
    assert.equal(new Set(results.map((voucher) => voucher.code)).size, 1);
    assert.equal(await prisma.voucher.count({ where: { createRequestKey } }), 1);
  });

  dbTest("creates VALUE voucher with remaining value", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher } = await loadModules();

    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 1500,
      },
      context.actorUserId,
    );

    assert.equal(voucher.status, VoucherStatus.ACTIVE);
    assert.equal(voucher.templateKey, "classic-v1");
    assert.equal(voucher.originalValueCzk, 1500);
    assert.equal(voucher.remainingValueCzk, 1500);
    assert.match(voucher.code, /^PP-\d{4}-[A-Z2-9]{6}$/);
  });

  dbTest("creates voucher with purchaser, recipient and message", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher } = await loadModules();

    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 900,
        purchaserName: "Marie Kupující",
        purchaserEmail: "marie@example.com",
        recipientName: "Jana Obdarovaná",
        message: "Krásnou péči v PP Studiu.",
      },
      context.actorUserId,
    );

    assert.equal(voucher.purchaserName, "Marie Kupující");
    assert.equal(voucher.purchaserEmail, "marie@example.com");
    assert.equal(voucher.recipientName, "Jana Obdarovaná");
    assert.equal(voucher.message, "Krásnou péči v PP Studiu.");
  });

  dbTest("creates SERVICE voucher with service snapshot", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher } = await loadModules();

    const voucher = await createVoucher(
      {
        type: VoucherType.SERVICE,
        ...baseVoucherMeta,
        serviceId: context.serviceId,
      },
      context.actorUserId,
    );

    assert.equal(voucher.status, VoucherStatus.ACTIVE);
    assert.equal(voucher.serviceId, context.serviceId);
    assert.equal(voucher.serviceNameSnapshot, "Lash lifting public");
    assert.equal(voucher.servicePriceSnapshotCzk, 1200);
    assert.equal(voucher.originalValueCzk, 1200);
    assert.equal(voucher.serviceDurationSnapshot, 60);
    assert.equal(voucher.remainingValueCzk, null);
  });

  dbTest("rejects SERVICE voucher when the selected service has no fixed price", async () => {
    assert.ok(seed);
    const context = seed;
    const { prisma, createVoucher, VoucherManagementError, voucherManagementErrorCodes } = await loadModules();
    const noPriceService = await prisma.service.create({
      data: {
        categoryId: context.categoryId,
        name: "Služba bez ceny",
        slug: `voucher-no-price-${randomUUID().slice(0, 8)}`,
        durationMinutes: 60,
        priceFromCzk: null,
        isActive: true,
      },
    });

    try {
      await assert.rejects(
        () => createVoucher({ type: VoucherType.SERVICE, ...baseVoucherMeta, serviceId: noPriceService.id }, context.actorUserId),
        (error: unknown) => error instanceof VoucherManagementError
          && error.code === voucherManagementErrorCodes.servicePriceMissing,
      );
      assert.equal(await prisma.voucher.count({ where: { createdByUserId: context.actorUserId, serviceId: noPriceService.id } }), 0);
    } finally {
      await prisma.service.delete({ where: { id: noPriceService.id } });
    }
  });

  dbTest("validates VALUE voucher for booking", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, validateVoucherForBookingInput } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 800,
      },
      context.actorUserId,
    );

    const result = await validateVoucherForBookingInput({
      code: voucher.code,
      serviceId: context.serviceId,
    });

    assert.equal(result.ok, true);
    assert.equal(result.ok && result.remainingValueCzk, 800);
  });

  dbTest("odmítne voucher před začátkem kalendářního dne a přijme ho během dne", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, validateVoucherForBookingInput } = await loadModules();
    const validFrom = new Date("2030-01-01T12:00:00.000Z");
    const voucher = await createVoucher(
      { type: VoucherType.VALUE, ...baseVoucherMeta, originalValueCzk: 800, validFrom },
      context.actorUserId,
    );

    const [before, atStart] = await Promise.all([
      validateVoucherForBookingInput({
        code: voucher.code,
        serviceId: context.serviceId,
        now: new Date("2029-12-31T21:59:59.999Z"),
      }),
      validateVoucherForBookingInput({ code: voucher.code, serviceId: context.serviceId, now: validFrom }),
    ]);

    assert.deepEqual(before, { ok: false, reason: "DRAFT" });
    assert.equal(atStart.ok, true);
  });

  dbTest("keeps future validFrom when creating a voucher", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher } = await loadModules();
    const validFrom = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const voucher = await createVoucher(
      { type: VoucherType.VALUE, ...baseVoucherMeta, originalValueCzk: 800, validFrom },
      context.actorUserId,
    );

    assert.equal(voucher.status, VoucherStatus.ACTIVE);
    assert.equal(voucher.validFrom.getTime(), validFrom.getTime());
  });

  dbTest("rejects cancelled voucher for booking validation and redemption", async () => {
    assert.ok(seed);
    const context = seed;
    const {
      prisma,
      createVoucher,
      validateVoucherForBookingInput,
      redeemVoucherForBooking,
      VoucherRedemptionError,
    } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 800,
      },
      context.actorUserId,
    );
    await prisma.voucher.update({
      where: { id: voucher.id },
      data: {
        status: VoucherStatus.CANCELLED,
        cancelReason: "Testovací zrušení",
        cancelledByUserId: context.actorUserId,
      },
    });

    const validation = await validateVoucherForBookingInput({
      code: voucher.code,
      serviceId: context.serviceId,
    });

    assert.deepEqual(validation, { ok: false, reason: "CANCELLED" });
    await assert.rejects(
      () =>
        redeemVoucherForBooking({
          voucherCode: voucher.code,
          bookingId: context.bookingIds[0],
          amountCzk: 800,
          redeemedByUserId: context.actorUserId,
          note: undefined,
        }),
      (error) => error instanceof VoucherRedemptionError && error.code === "VOUCHER_NOT_REDEEMABLE",
    );
  });

  dbTest("validates SERVICE voucher for matching service", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, validateVoucherForBookingInput } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.SERVICE,
        ...baseVoucherMeta,
        serviceId: context.serviceId,
      },
      context.actorUserId,
    );

    const result = await validateVoucherForBookingInput({
      code: voucher.code,
      serviceId: context.serviceId,
    });

    assert.equal(result.ok, true);
    assert.equal(result.ok && result.serviceNameSnapshot, "Lash lifting public");
  });

  dbTest("rejects SERVICE voucher for different service", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, validateVoucherForBookingInput } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.SERVICE,
        ...baseVoucherMeta,
        serviceId: context.serviceId,
      },
      context.actorUserId,
    );

    const result = await validateVoucherForBookingInput({
      code: voucher.code,
      serviceId: context.otherServiceId,
    });

    assert.deepEqual(result, {
      ok: false,
      reason: "SERVICE_MISMATCH",
      serviceNameSnapshot: "Lash lifting public",
    });
  });

  dbTest("rozlišuje propadlý voucher a voucher bez zůstatku", async () => {
    assert.ok(seed);
    const context = seed;
    const { prisma, createVoucher, validateVoucherForBookingInput } = await loadModules();
    const [expiredVoucher, exhaustedVoucher] = await Promise.all([
      createVoucher(
        { type: VoucherType.VALUE, ...baseVoucherMeta, originalValueCzk: 800 },
        context.actorUserId,
      ),
      createVoucher(
        { type: VoucherType.VALUE, ...baseVoucherMeta, originalValueCzk: 800 },
        context.actorUserId,
      ),
    ]);
    await Promise.all([
      prisma.voucher.update({
        where: { id: expiredVoucher.id },
        data: { validUntil: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) },
      }),
      prisma.voucher.update({
        where: { id: exhaustedVoucher.id },
        data: { status: VoucherStatus.PARTIALLY_REDEEMED, remainingValueCzk: 0 },
      }),
    ]);

    const [expiredResult, exhaustedResult] = await Promise.all([
      validateVoucherForBookingInput({ code: expiredVoucher.code, serviceId: context.serviceId }),
      validateVoucherForBookingInput({ code: exhaustedVoucher.code, serviceId: context.serviceId }),
    ]);

    assert.deepEqual(expiredResult, { ok: false, reason: "EXPIRED" });
    assert.deepEqual(exhaustedResult, { ok: false, reason: "NO_REMAINING_VALUE" });
  });

  dbTest("rejects voucher before validFrom during redemption", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, redeemVoucherForBooking, VoucherRedemptionError } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 800,
        validFrom: new Date(Date.now() + 24 * 60 * 60 * 1000),
      },
      context.actorUserId,
    );

    await assert.rejects(
      () =>
        redeemVoucherForBooking({
          voucherCode: voucher.code,
          bookingId: context.bookingIds[0],
          amountCzk: 800,
          redeemedByUserId: context.actorUserId,
          note: undefined,
        }),
      (error) => error instanceof VoucherRedemptionError && error.code === "VOUCHER_NOT_REDEEMABLE",
    );
  });

  dbTest("odmítá redemption pro nedokončené, zrušené i no-show rezervace", async () => {
    assert.ok(seed);
    const context = seed;
    const { prisma, createVoucher, redeemVoucherForBooking, VoucherRedemptionError } = await loadModules();
    const cases = [
      [context.bookingIds[0], BookingStatus.PENDING],
      [context.bookingIds[1], BookingStatus.CONFIRMED],
      [context.bookingIds[2], BookingStatus.CANCELLED],
      [context.bookingIds[3], BookingStatus.NO_SHOW],
    ] as const;

    try {
      for (const [bookingId, status] of cases) {
        const voucher = await createVoucher(
          { type: VoucherType.VALUE, ...baseVoucherMeta, originalValueCzk: 400 },
          context.actorUserId,
        );
        await prisma.booking.update({ where: { id: bookingId }, data: { status } });

        await assert.rejects(
          () => redeemVoucherForBooking({
            voucherCode: voucher.code,
            bookingId,
            amountCzk: 400,
            redeemedByUserId: context.actorUserId,
            note: undefined,
          }),
          (error) => error instanceof VoucherRedemptionError && error.code === "BOOKING_STATUS_NOT_ELIGIBLE",
        );

        const unchanged = await prisma.voucher.findUniqueOrThrow({
          where: { id: voucher.id },
          select: { remainingValueCzk: true, status: true },
        });
        assert.deepEqual(unchanged, { remainingValueCzk: 400, status: VoucherStatus.ACTIVE });
        assert.equal(await prisma.voucherRedemption.count({ where: { voucherId: voucher.id } }), 0);
      }
    } finally {
      await prisma.booking.updateMany({
        where: { id: { in: context.bookingIds } },
        data: { status: BookingStatus.COMPLETED },
      });
    }
  });

  dbTest("storno ani no-show neobejdou dřívější voucherové čerpání", async () => {
    assert.ok(seed);
    const context = seed;
    const { prisma, createVoucher, applyAdminBookingStatusChange } = await loadModules();
    const bookingId = context.bookingIds[0];
    const voucher = await createVoucher(
      { type: VoucherType.VALUE, ...baseVoucherMeta, originalValueCzk: 500 },
      context.actorUserId,
    );

    try {
      await prisma.booking.update({ where: { id: bookingId }, data: { status: BookingStatus.CONFIRMED } });
      await prisma.voucher.update({
        where: { id: voucher.id },
        data: { remainingValueCzk: 300, status: VoucherStatus.PARTIALLY_REDEEMED },
      });
      await prisma.voucherRedemption.create({
        data: { voucherId: voucher.id, bookingId, amountCzk: 200, redeemedByUserId: context.actorUserId },
      });

      const cancellation = await applyAdminBookingStatusChange({
        bookingId,
        targetStatus: BookingStatus.CANCELLED,
        actorUserId: context.actorUserId,
        notifyClient: true,
      });
      assert.equal(cancellation.status, "voucher-redemption-blocked");

      const noShow = await applyAdminBookingStatusChange({
        bookingId,
        targetStatus: BookingStatus.NO_SHOW,
        actorUserId: context.actorUserId,
        notifyClient: false,
        now: new Date(Date.now() + 60 * 60 * 1000),
      });
      assert.equal(noShow.status, "voucher-redemption-blocked");

      const [unchangedBooking, unchangedVoucher] = await Promise.all([
        prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { status: true } }),
        prisma.voucher.findUniqueOrThrow({ where: { id: voucher.id }, select: { remainingValueCzk: true, status: true } }),
      ]);
      assert.equal(unchangedBooking.status, BookingStatus.CONFIRMED);
      assert.deepEqual(unchangedVoucher, { remainingValueCzk: 300, status: VoucherStatus.PARTIALLY_REDEEMED });
    } finally {
      await prisma.booking.update({ where: { id: bookingId }, data: { status: BookingStatus.COMPLETED } });
    }
  });

  dbTest("redeems VALUE voucher partially and then to zero", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, redeemVoucherForBooking } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 1000,
      },
      context.actorUserId,
    );

    const partial = await redeemVoucherForBooking({
      voucherCode: voucher.code,
      bookingId: context.bookingIds[0],
      amountCzk: 400,
      redeemedByUserId: context.actorUserId,
      note: undefined,
    });

    assert.equal(partial.voucher.remainingValueCzk, 600);
    assert.equal(partial.voucher.status, VoucherStatus.PARTIALLY_REDEEMED);
    assert.equal(partial.redemption.amountCzk, 400);

    const final = await redeemVoucherForBooking({
      voucherCode: voucher.code,
      bookingId: context.bookingIds[1],
      amountCzk: 600,
      redeemedByUserId: context.actorUserId,
      note: undefined,
    });

    assert.equal(final.voucher.remainingValueCzk, 0);
    assert.equal(final.voucher.status, VoucherStatus.REDEEMED);
  });

  dbTest("redeems VALUE voucher with a single full amount", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, redeemVoucherForBooking } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 1200,
      },
      context.actorUserId,
    );

    const result = await redeemVoucherForBooking({
      voucherCode: voucher.code,
      bookingId: context.bookingIds[0],
      amountCzk: 1200,
      redeemedByUserId: context.actorUserId,
      note: undefined,
    });

    assert.equal(result.voucher.remainingValueCzk, 0);
    assert.equal(result.voucher.status, VoucherStatus.REDEEMED);
    assert.equal(result.redemption.amountCzk, 1200);
  });

  dbTest("redeems remaining VALUE balance when requested amount is higher", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, redeemVoucherForBooking } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 500,
      },
      context.actorUserId,
    );

    const result = await redeemVoucherForBooking({
      voucherCode: voucher.code,
      bookingId: context.bookingIds[0],
      amountCzk: 1200,
      redeemedByUserId: context.actorUserId,
      note: undefined,
    });

    assert.equal(result.voucher.remainingValueCzk, 0);
    assert.equal(result.voucher.status, VoucherStatus.REDEEMED);
    assert.equal(result.redemption.amountCzk, 500);
  });

  dbTest("souběžné redemption requesty nepřekročí zůstatek voucheru", async () => {
    assert.ok(seed);
    const context = seed;
    const { prisma, createVoucher, redeemVoucherForBooking, VoucherRedemptionError } = await loadModules();
    const voucher = await createVoucher(
      { type: VoucherType.VALUE, ...baseVoucherMeta, originalValueCzk: 1000 },
      context.actorUserId,
    );

    const results = await Promise.allSettled([
      redeemVoucherForBooking({
        voucherCode: voucher.code,
        bookingId: context.bookingIds[0],
        amountCzk: 700,
        redeemedByUserId: context.actorUserId,
        note: undefined,
      }),
      redeemVoucherForBooking({
        voucherCode: voucher.code,
        bookingId: context.bookingIds[1],
        amountCzk: 700,
        redeemedByUserId: context.actorUserId,
        note: undefined,
      }),
    ]);

    for (const result of results) {
      if (result.status === "rejected") {
        assert.ok(result.reason instanceof VoucherRedemptionError);
      }
    }

    const [redemptions, finalVoucher] = await Promise.all([
      prisma.voucherRedemption.findMany({ where: { voucherId: voucher.id }, select: { amountCzk: true } }),
      prisma.voucher.findUniqueOrThrow({ where: { id: voucher.id }, select: { remainingValueCzk: true, status: true } }),
    ]);
    const redeemedTotal = redemptions.reduce((total, redemption) => total + (redemption.amountCzk ?? 0), 0);

    assert.ok(redeemedTotal <= 1000);
    assert.equal((finalVoucher.remainingValueCzk ?? 0) + redeemedTotal, 1000);
    assert.equal(finalVoucher.status, redeemedTotal === 1000 ? VoucherStatus.REDEEMED : VoucherStatus.PARTIALLY_REDEEMED);
  });

  dbTest("blocks another voucher redemption on an already paid booking", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, redeemVoucherForBooking, VoucherRedemptionError } = await loadModules();
    const firstVoucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 500,
      },
      context.actorUserId,
    );
    const secondVoucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 500,
      },
      context.actorUserId,
    );

    await redeemVoucherForBooking({
      voucherCode: firstVoucher.code,
      bookingId: context.bookingIds[0],
      amountCzk: 500,
      redeemedByUserId: context.actorUserId,
      note: undefined,
    });

    await assert.rejects(
      () =>
        redeemVoucherForBooking({
          voucherCode: secondVoucher.code,
          bookingId: context.bookingIds[0],
          amountCzk: 500,
          redeemedByUserId: context.actorUserId,
      note: undefined,
        }),
      (error) => error instanceof VoucherRedemptionError && error.code === "BOOKING_ALREADY_REDEEMED",
    );
  });

  dbTest("redeems SERVICE voucher and blocks second redemption", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, redeemVoucherForBooking, VoucherRedemptionError } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.SERVICE,
        ...baseVoucherMeta,
        serviceId: context.serviceId,
      },
      context.actorUserId,
    );

    const result = await redeemVoucherForBooking({
      voucherCode: voucher.code,
      bookingId: context.bookingIds[2],
      redeemedByUserId: context.actorUserId,
      note: undefined,
    });

    assert.equal(result.voucher.status, VoucherStatus.REDEEMED);
    assert.equal(result.redemption.amountCzk, 1200);
    assert.equal(result.redemption.serviceNameSnapshot, "Lash lifting public");

    await assert.rejects(
      () =>
        redeemVoucherForBooking({
          voucherCode: voucher.code,
          bookingId: context.bookingIds[3],
          redeemedByUserId: context.actorUserId,
      note: undefined,
        }),
      (error) => error instanceof VoucherRedemptionError && error.code === "VOUCHER_NOT_REDEEMABLE",
    );
  });

  dbTest("redeems SERVICE voucher by service snapshot when booking has final price", async () => {
    assert.ok(seed);
    const context = seed;
    const { prisma, createVoucher, redeemVoucherForBooking } = await loadModules();
    const isolatedWindow = await findIsolatedVoucherWindow(prisma, randomUUID().slice(0, 8), 60);
    const slot = await prisma.availabilitySlot.create({
      data: {
        startsAt: isolatedWindow.startsAt,
        endsAt: isolatedWindow.endsAt,
        status: AvailabilitySlotStatus.PUBLISHED,
        publishedAt: new Date(isolatedWindow.startsAt.getTime() - 24 * 60 * 60 * 1000),
      },
    });
    const booking = await prisma.booking.create({
      data: {
        clientId: context.clientId,
        slotId: slot.id,
        serviceId: context.serviceId,
        source: BookingSource.WEB,
        status: BookingStatus.COMPLETED,
        clientNameSnapshot: "Jana Voucherová",
        clientEmailSnapshot: "jana-voucher@example.com",
        clientPhoneSnapshot: "+420777111222",
        serviceNameSnapshot: "Lash lifting public",
        serviceDurationMinutes: 60,
        servicePriceFromCzk: 1200,
        finalPriceCzk: 900,
        priceAdjustmentReason: "Testovací individuální cena",
        scheduledStartsAt: slot.startsAt,
        scheduledEndsAt: slot.endsAt,
      },
    });
    const voucher = await createVoucher(
      {
        type: VoucherType.SERVICE,
        ...baseVoucherMeta,
        serviceId: context.serviceId,
      },
      context.actorUserId,
    );

    try {
      const result = await redeemVoucherForBooking({
        voucherCode: voucher.code,
        bookingId: booking.id,
        redeemedByUserId: context.actorUserId,
        note: undefined,
      });

      assert.equal(result.voucher.status, VoucherStatus.REDEEMED);
      assert.equal(result.redemption.amountCzk, 1200);
      assert.equal(result.redemption.serviceNameSnapshot, "Lash lifting public");
    } finally {
      await prisma.voucherRedemption.deleteMany({ where: { bookingId: booking.id } });
      await prisma.booking.delete({ where: { id: booking.id } });
      await prisma.availabilitySlot.delete({ where: { id: slot.id } });
    }
  });

  dbTest("rejects SERVICE redemption without a price snapshot instead of using the current service price", async () => {
    assert.ok(seed);
    const context = seed;
    const { prisma, redeemVoucherForBooking, VoucherRedemptionError, voucherRedemptionErrorCodes } = await loadModules();
    const voucher = await prisma.voucher.create({
      data: {
        code: `PP-CORRUPT-${randomUUID().slice(0, 8).toUpperCase()}`,
        type: VoucherType.SERVICE,
        status: VoucherStatus.ACTIVE,
        serviceId: context.serviceId,
        serviceNameSnapshot: "Lash lifting public",
        servicePriceSnapshotCzk: null,
        validFrom: new Date("2026-01-01T00:00:00.000Z"),
        validUntil: new Date("2030-01-01T00:00:00.000Z"),
      },
    });

    try {
      await assert.rejects(
        () => redeemVoucherForBooking({
          voucherCode: voucher.code,
          bookingId: context.bookingIds[0],
          redeemedByUserId: context.actorUserId,
          note: undefined,
        }),
        (error: unknown) => error instanceof VoucherRedemptionError
          && error.code === voucherRedemptionErrorCodes.servicePriceSnapshotMissing,
      );
      assert.equal(await prisma.voucherRedemption.count({ where: { voucherId: voucher.id } }), 0);
      assert.equal((await prisma.voucher.findUniqueOrThrow({ where: { id: voucher.id } })).status, VoucherStatus.ACTIVE);
    } finally {
      await prisma.voucher.delete({ where: { id: voucher.id } });
    }
  });

  dbTest("booking detail nepoužije aktuální cenu pro corrupt SERVICE voucher", async () => {
    assert.ok(seed);
    const context = seed;
    const {
      prisma,
      getAdminBookingDetailData,
      redeemVoucherForBooking,
      VoucherRedemptionError,
      voucherRedemptionErrorCodes,
    } = await loadModules();
    const voucher = await prisma.voucher.create({
      data: {
        code: `PP-CORRUPT-READ-${randomUUID().slice(0, 8).toUpperCase()}`,
        type: VoucherType.SERVICE,
        status: VoucherStatus.ACTIVE,
        serviceId: context.serviceId,
        serviceNameSnapshot: "Lash lifting public",
        servicePriceSnapshotCzk: null,
        validFrom: new Date("2026-01-01T00:00:00.000Z"),
        validUntil: new Date("2030-01-01T00:00:00.000Z"),
        createdByUserId: context.actorUserId,
      },
    });

    try {
      await prisma.service.update({ where: { id: context.serviceId }, data: { priceFromCzk: 1590 } });
      await prisma.booking.update({
        where: { id: context.bookingIds[0] },
        data: {
          servicePriceFromCzk: 1590,
          intendedVoucherId: voucher.id,
          intendedVoucherCodeSnapshot: voucher.code,
          intendedVoucherValidatedAt: new Date(),
        },
      });

      const detail = await getAdminBookingDetailData("owner", context.bookingIds[0]);
      assert.ok(detail?.voucher.intendedVoucher);
      assert.equal(detail.voucher.paymentSummary.totalPriceCzk, 1590);
      assert.equal(detail.voucher.intendedVoucher.defaultRedeemAmountCzk, null);

      await assert.rejects(
        () => redeemVoucherForBooking({
          voucherCode: voucher.code,
          bookingId: context.bookingIds[0],
          redeemedByUserId: context.actorUserId,
          note: undefined,
        }),
        (error: unknown) => error instanceof VoucherRedemptionError
          && error.code === voucherRedemptionErrorCodes.servicePriceSnapshotMissing,
      );
    } finally {
      await prisma.booking.update({
        where: { id: context.bookingIds[0] },
        data: {
          servicePriceFromCzk: 1200,
          intendedVoucherId: null,
          intendedVoucherCodeSnapshot: null,
          intendedVoucherValidatedAt: null,
        },
      });
      await prisma.service.update({ where: { id: context.serviceId }, data: { priceFromCzk: 1200 } });
      await prisma.voucher.delete({ where: { id: voucher.id } });
    }
  });

  dbTest("rejects SERVICE voucher redemption for different service", async () => {
    assert.ok(seed);
    const context = seed;
    const { prisma, createVoucher, redeemVoucherForBooking, VoucherRedemptionError } = await loadModules();
    const isolatedWindow = await findIsolatedVoucherWindow(prisma, randomUUID().slice(0, 8), 45);
    const otherSlot = await prisma.availabilitySlot.create({
      data: {
        startsAt: isolatedWindow.startsAt,
        endsAt: isolatedWindow.endsAt,
        status: AvailabilitySlotStatus.PUBLISHED,
        publishedAt: new Date(isolatedWindow.startsAt.getTime() - 24 * 60 * 60 * 1000),
      },
    });
    const otherBooking = await prisma.booking.create({
      data: {
        clientId: context.clientId,
        slotId: otherSlot.id,
        serviceId: context.otherServiceId,
        source: BookingSource.WEB,
        status: BookingStatus.COMPLETED,
        clientNameSnapshot: "Jana Voucherová",
        clientEmailSnapshot: "jana-voucher@example.com",
        clientPhoneSnapshot: "+420777111222",
        serviceNameSnapshot: "Úprava obočí",
        serviceDurationMinutes: 45,
        servicePriceFromCzk: 900,
        scheduledStartsAt: otherSlot.startsAt,
        scheduledEndsAt: otherSlot.endsAt,
      },
    });
    const voucher = await createVoucher(
      {
        type: VoucherType.SERVICE,
        ...baseVoucherMeta,
        serviceId: context.serviceId,
      },
      context.actorUserId,
    );

    try {
      await assert.rejects(
        () =>
          redeemVoucherForBooking({
            voucherCode: voucher.code,
            bookingId: otherBooking.id,
            redeemedByUserId: context.actorUserId,
      note: undefined,
          }),
        (error) => error instanceof VoucherRedemptionError && error.code === "SERVICE_MISMATCH",
      );
    } finally {
      await prisma.voucherRedemption.deleteMany({ where: { bookingId: otherBooking.id } });
      await prisma.booking.delete({ where: { id: otherBooking.id } });
      await prisma.availabilitySlot.delete({ where: { id: otherSlot.id } });
    }
  });

  dbTest("blocks already redeemed VALUE voucher from a second use", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, redeemVoucherForBooking, VoucherRedemptionError } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 500,
      },
      context.actorUserId,
    );

    await redeemVoucherForBooking({
      voucherCode: voucher.code,
      bookingId: context.bookingIds[0],
      amountCzk: 500,
      redeemedByUserId: context.actorUserId,
      note: undefined,
    });

    await assert.rejects(
      () =>
        redeemVoucherForBooking({
          voucherCode: voucher.code,
          bookingId: context.bookingIds[1],
          amountCzk: 1,
          redeemedByUserId: context.actorUserId,
      note: undefined,
        }),
      (error) => error instanceof VoucherRedemptionError && error.code === "VOUCHER_NOT_REDEEMABLE",
    );
  });

  dbTest("keeps admin booking detail usable without voucher", async () => {
    assert.ok(seed);
    const context = seed;
    const { getAdminBookingDetailData } = await loadModules();

    const detail = await getAdminBookingDetailData("owner", context.bookingIds[0]);

    assert.ok(detail);
    assert.equal(detail.voucher.intendedVoucher, null);
    assert.equal(detail.voucher.intendedVoucherCodeSnapshot, null);
    assert.ok(Array.isArray(detail.voucher.redemptions));
    assert.equal(detail.voucher.paymentSummary.totalPriceCzk, 1200);
    assert.equal(detail.voucher.paymentSummary.voucherPaidCzk, 0);
    assert.equal(detail.voucher.paymentSummary.paidAmountCzk, 0);
    assert.equal(detail.voucher.paymentSummary.remainingAmountCzk, 1200);
    assert.equal(detail.voucher.paymentSummary.paymentStatus, "UNPAID");
  });

  dbTest("shows partially paid admin booking detail after VALUE voucher redemption", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, redeemVoucherForBooking, getAdminBookingDetailData } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 500,
      },
      context.actorUserId,
    );

    await redeemVoucherForBooking({
      voucherCode: voucher.code,
      bookingId: context.bookingIds[0],
      amountCzk: 500,
      redeemedByUserId: context.actorUserId,
      note: undefined,
    });

    const detail = await getAdminBookingDetailData("owner", context.bookingIds[0]);

    assert.ok(detail);
    assert.equal(detail.voucher.paymentSummary.totalPriceCzk, 1200);
    assert.equal(detail.voucher.paymentSummary.voucherPaidCzk, 500);
    assert.equal(detail.voucher.paymentSummary.paidAmountCzk, 500);
    assert.equal(detail.voucher.paymentSummary.remainingAmountCzk, 700);
    assert.equal(detail.voucher.paymentSummary.paymentStatus, "PARTIALLY_PAID");
  });

  dbTest("shows paid admin booking detail after full VALUE voucher redemption", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, redeemVoucherForBooking, getAdminBookingDetailData } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.VALUE,
        ...baseVoucherMeta,
        originalValueCzk: 1200,
      },
      context.actorUserId,
    );

    await redeemVoucherForBooking({
      voucherCode: voucher.code,
      bookingId: context.bookingIds[1],
      amountCzk: 1200,
      redeemedByUserId: context.actorUserId,
      note: undefined,
    });

    const detail = await getAdminBookingDetailData("owner", context.bookingIds[1]);

    assert.ok(detail);
    assert.equal(detail.voucher.paymentSummary.totalPriceCzk, 1200);
    assert.equal(detail.voucher.paymentSummary.voucherPaidCzk, 1200);
    assert.equal(detail.voucher.paymentSummary.paidAmountCzk, 1200);
    assert.equal(detail.voucher.paymentSummary.remainingAmountCzk, 0);
    assert.equal(detail.voucher.paymentSummary.paymentStatus, "PAID");
  });

  dbTest("shows paid admin booking detail after SERVICE voucher redemption matching service price", async () => {
    assert.ok(seed);
    const context = seed;
    const { createVoucher, redeemVoucherForBooking, getAdminBookingDetailData } = await loadModules();
    const voucher = await createVoucher(
      {
        type: VoucherType.SERVICE,
        ...baseVoucherMeta,
        serviceId: context.serviceId,
      },
      context.actorUserId,
    );

    await redeemVoucherForBooking({
      voucherCode: voucher.code,
      bookingId: context.bookingIds[2],
      redeemedByUserId: context.actorUserId,
      note: undefined,
    });

    const detail = await getAdminBookingDetailData("owner", context.bookingIds[2]);

    assert.ok(detail);
    assert.equal(detail.voucher.paymentSummary.totalPriceCzk, 1200);
    assert.equal(detail.voucher.paymentSummary.voucherPaidCzk, 1200);
    assert.equal(detail.voucher.paymentSummary.paidAmountCzk, 1200);
    assert.equal(detail.voucher.paymentSummary.remainingAmountCzk, 0);
    assert.equal(detail.voucher.paymentSummary.paymentStatus, "PAID");
  });
});
