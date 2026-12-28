import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { AdminRole, AdminSecurityEventResult, AdminSecurityEventType, BookingActorType, BookingStatus, BookingSubmissionOutcome, EmailLogStatus, EmailLogType, ServiceChangeOperation, VoucherChangeOperation, VoucherType } from "@/generated/prisma/browser";
import { Prisma } from "@/generated/prisma/client";

import { formatServicePrice } from "./admin-service-format";

process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";

const dbTest = process.env.RUN_DB_INTEGRATION_TESTS === "1" ? test : test.skip;

dbTest("OWNER vidí bezpečnostní událost a raw IP, SALON ji nedostane", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = randomUUID();
  const ipAddress = "198.51.100.77";
  const emailAddress = `synthetic-${suffix}@example.test`;
  const event = await prisma.adminSecurityEvent.create({
    data: {
      eventType: AdminSecurityEventType.ADMIN_LOGIN,
      result: AdminSecurityEventResult.FAILURE,
      reasonCode: `ADMIN_LOGIN_TEST_${suffix}`,
      ipAddress,
      emailAddress,
            requestId: randomUUID(),
      requestPath: "/api/auth/login",
      requestMethod: "POST",
    },
  });

  try {
    const [owner, salon] = await Promise.all([
      getAdminLogsData({ area: "owner", view: "system", source: "security", query: suffix }),
      getAdminLogsData({ area: "salon", view: "system", source: "security", query: suffix }),
    ]);
    assert.equal(owner.items.length, 1);
    assert.equal(owner.items[0]?.ipAddress, ipAddress);
    assert.equal(owner.items[0]?.emailAddress, emailAddress);
    assert.equal(owner.items[0]?.description, `ADMIN_LOGIN_TEST_${suffix}`);
    assert.equal(salon.items.length, 0);
  } finally {
    await prisma.adminSecurityEvent.delete({ where: { id: event.id } });
  }
});

dbTest("souběžná aktivace pozvánky zapíše právě jeden atomický bezpečnostní audit", async () => {
  const { prisma } = await import("@/lib/prisma");
  const { consumeAdminInviteToken } = await import("./admin-invite-token-db");
  const suffix = randomUUID();
  const now = new Date();
  const requestId = randomUUID();
  const sessionId = randomUUID();
  const firstPasswordHash = `synthetic-hash-first-${suffix}`;
  const secondPasswordHash = `synthetic-hash-second-${suffix}`;
  const user = await prisma.adminUser.create({
    data: {
      email: `admin-security-${suffix}@example.test`,
      name: `Audit souběhu ${suffix}`,
      role: AdminRole.SALON,
      invitedAt: now,
    },
  });
  const tokenHash = `synthetic-invite-hash-${suffix}`;
  await prisma.adminUserInviteToken.create({
    data: { userId: user.id, tokenHash, expiresAt: new Date(now.getTime() + 60_000) },
  });
  await prisma.adminSession.create({
    data: { id: sessionId, userId: user.id, authVersion: 0, absoluteExpiresAt: new Date(now.getTime() + 60_000) },
  });

  try {
    const results = await Promise.all([
      consumeAdminInviteToken({
        tokenHash,
        passwordHash: firstPasswordHash,
        now,
        securityAudit: { ipAddress: "198.51.100.91", requestId, userAgent: "integration-test" },
      }),
      consumeAdminInviteToken({
        tokenHash,
        passwordHash: secondPasswordHash,
        now,
        securityAudit: { ipAddress: "198.51.100.91", requestId, userAgent: "integration-test" },
      }),
    ]);
    assert.deepEqual([...results].sort(), ["activated", "already-used"]);

    const [updatedUser, token, session, events] = await Promise.all([
      prisma.adminUser.findUniqueOrThrow({ where: { id: user.id }, select: { passwordHash: true, authVersion: true } }),
      prisma.adminUserInviteToken.findUniqueOrThrow({ where: { tokenHash } }),
      prisma.adminSession.findUniqueOrThrow({ where: { id: sessionId } }),
      prisma.adminSecurityEvent.findMany({ where: { requestId } }),
    ]);
    assert.ok([firstPasswordHash, secondPasswordHash].includes(updatedUser.passwordHash ?? ""));
    assert.equal(updatedUser.authVersion, 1);
    assert.ok(token.usedAt);
    assert.ok(session.revokedAt);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.eventType, AdminSecurityEventType.ADMIN_INVITE_ACTIVATION);
    assert.equal(events[0]?.result, AdminSecurityEventResult.SUCCESS);
    assert.equal(events[0]?.actorAdminUserId, user.id);
    assert.equal(events[0]?.ipAddress, "198.51.100.91");
  } finally {
    await prisma.adminSecurityEvent.deleteMany({ where: { requestId } });
    await prisma.adminUser.delete({ where: { id: user.id } });
  }
});

dbTest("admin datumové filtry používají pražský den pro Události, E-maily, Systém i Pozornost", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = `admin-log-prague-date-${randomUUID()}`;
  const beforeDay = new Date("2026-08-15T21:59:59.999Z");
  const dayStart = new Date("2026-08-15T22:00:00.000Z");
  const dayEnd = new Date("2026-08-16T21:59:59.999Z");
  const afterDay = new Date("2026-08-16T22:00:00.000Z");
  const timestamps = [beforeDay, dayStart, dayEnd, afterDay];

  try {
    await Promise.all([
      prisma.emailLog.createMany({ data: timestamps.map((createdAt, index) => ({
        type: EmailLogType.GENERIC,
        status: EmailLogStatus.FAILED,
        recipientEmail: `${index}-${suffix}@example.test`,
        subject: `E-mail ${suffix} ${index}`,
        templateKey: "admin-log-prague-date",
        errorMessage: "Regresní selhání",
        createdAt,
      })) }),
      prisma.bookingSubmissionLog.createMany({ data: timestamps.map((createdAt, index) => ({
        outcome: BookingSubmissionOutcome.FAILED,
        failureCode: `ADMIN_DATE_${index}`,
        failureReason: `Systém ${suffix} ${index}`,
        createdAt,
      })) }),
      prisma.voucher.createMany({ data: timestamps.map((createdAt, index) => ({
        code: `DATE-${index}-${suffix}`,
        type: VoucherType.VALUE,
        originalValueCzk: 100,
        remainingValueCzk: 100,
        purchaserName: `${suffix} ${index}`,
        createdAt,
      })) }),
    ]);

    const filters = { area: "owner" as const, query: suffix, dateFrom: "2026-08-16", dateTo: "2026-08-16" };
    const [events, emails, system, attention] = await Promise.all([
      getAdminLogsData({ ...filters, view: "events", source: "voucher" }),
      getAdminLogsData({ ...filters, view: "emails", source: "email" }),
      getAdminLogsData({ ...filters, view: "system", source: "submission" }),
      getAdminLogsData({ ...filters, view: "attention", source: "email" }),
    ]);

    for (const data of [events, emails, system, attention]) {
      assert.equal(data.total, 2);
      assert.equal(data.items.length, 2);
      assert.equal(data.items.every((item) => item.occurredAt >= dayStart.toISOString() && item.occurredAt < afterDay.toISOString()), true);
    }
  } finally {
    await Promise.all([
      prisma.emailLog.deleteMany({ where: { subject: { contains: suffix } } }),
      prisma.bookingSubmissionLog.deleteMany({ where: { failureReason: { contains: suffix } } }),
      prisma.voucher.deleteMany({ where: { purchaserName: { contains: suffix } } }),
    ]);
  }
});

dbTest("technický přehled skrývá úspěšné rezervace a filtr je vrací před stránkováním", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = `admin-system-success-${randomUUID()}`;
  const start = new Date("2030-01-01T12:00:00.000Z").getTime();

  try {
    await prisma.bookingSubmissionLog.createMany({ data: [
      ...Array.from({ length: 55 }, (_, index) => ({
        outcome: BookingSubmissionOutcome.SUCCESS,
        failureCode: index % 2 === 0 ? null : "BOOKING_SUCCESS",
        failureReason: `${suffix} rezervace ${index}`,
        createdAt: new Date(start + index * 1_000),
      })),
      { outcome: BookingSubmissionOutcome.FAILED, failureCode: "UNEXPECTED_ERROR", failureReason: `${suffix} chyba` },
      { outcome: BookingSubmissionOutcome.SUCCESS, failureCode: "ADMIN_LOGIN_SUCCESS", failureReason: `${suffix} přihlášení` },
      { outcome: BookingSubmissionOutcome.SUCCESS, failureCode: "PUBLIC_VOUCHER_VERIFY_SUCCESS", failureReason: `${suffix} voucher` },
    ] });

    const common = { area: "owner" as const, view: "system", query: suffix };
    const normal = await getAdminLogsData(common);
    assert.equal(normal.total, 3);
    assert.deepEqual(new Set(normal.items.map((item) => item.title)), new Set([
      "Odeslání rezervace selhalo", "Přihlášení administrátora", "Veřejné ověření voucheru",
    ]));

    const first = await getAdminLogsData({ ...common, severity: "success" });
    const second = await getAdminLogsData({ ...common, severity: "success", page: "2" });
    assert.equal(first.total, 55);
    assert.equal(first.pageCount, 2);
    assert.equal(first.items.length, 50);
    assert.equal(second.items.length, 5);
    assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 55);
    assert.equal(first.items.every((item) => item.title === "Rezervační formulář úspěšně zpracován"), true);
  } finally {
    await prisma.bookingSubmissionLog.deleteMany({ where: { failureReason: { contains: suffix } } });
  }
});

dbTest("admin logy rozliší submission typy, Pozornost a SALON scope", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = `admin-logs-${randomUUID()}`;

  try {
    await prisma.bookingSubmissionLog.createMany({
      data: [
        { outcome: BookingSubmissionOutcome.FAILED, failureCode: "ADMIN_LOGIN_INVALID_CREDENTIALS", failureReason: `Neplatný login ${suffix}` },
        { outcome: BookingSubmissionOutcome.FAILED, failureCode: "PUBLIC_VOUCHER_VERIFY_PUBLIC_PAGE_NOT_FOUND_OR_INVALID", failureReason: `Neplatný voucher ${suffix}` },
        { outcome: BookingSubmissionOutcome.FAILED, failureCode: "VALIDATION_ERROR", failureReason: `Běžná validace ${suffix}` },
        { outcome: BookingSubmissionOutcome.FAILED, failureCode: "UNEXPECTED_ERROR", failureReason: `Kritická chyba ${suffix}` },
      ],
    });

    const system = await getAdminLogsData({ area: "owner", view: "system", query: suffix });
    assert.deepEqual(new Set(system.items.map((item) => item.title)), new Set([
      "Přihlášení administrátora",
      "Ověření voucheru · Veřejná stránka",
      "Odeslání rezervace selhalo",
    ]));
    assert.equal(system.items.find((item) => item.description?.startsWith("Neplatný login"))?.severity, "info");
    assert.equal(system.items.find((item) => item.description?.startsWith("Kritická chyba"))?.severity, "error");

    const systemInfo = await getAdminLogsData({ area: "owner", view: "system", query: suffix, severity: "info" });
    assert.equal(systemInfo.items.length, 3);
    assert.equal(systemInfo.items.every((item) => item.severity === "info"), true);
    const systemErrors = await getAdminLogsData({ area: "owner", view: "system", query: suffix, severity: "error" });
    const criticalDescription = `Kritická chyba ${suffix} Přesná příčina není v tomto záznamu uložena.`;
    assert.deepEqual(systemErrors.items.map((item) => item.description), [criticalDescription]);

    const attention = await getAdminLogsData({ area: "owner", view: "attention", query: suffix });
    assert.deepEqual(attention.items.map((item) => item.description), [criticalDescription]);
    assert.ok(attention.attention.critical >= 1);

    const salonAttention = await getAdminLogsData({ area: "salon", view: "attention", query: suffix });
    assert.equal(salonAttention.items.some((item) => item.sourceType === "submission"), false);
    assert.equal(salonAttention.attention.critical, 0);
  } finally {
    await prisma.bookingSubmissionLog.deleteMany({ where: { failureReason: { contains: suffix } } });
  }
});

dbTest("jen OWNER dohledá veřejné ověření podle kódu uloženého v metadatech", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const voucherCode = `Test-${randomUUID()}`;
  const metadata = { voucherCode, voucherId: "test-id", voucherStatus: "ACTIVE" };
  const entries = await prisma.bookingSubmissionLog.createManyAndReturn({
    data: [
      { outcome: BookingSubmissionOutcome.SUCCESS, failureCode: "PUBLIC_VOUCHER_VERIFY_PUBLIC_BOOKING_SUCCESS", metadata },
      { outcome: BookingSubmissionOutcome.FAILED, failureCode: "PUBLIC_VOUCHER_VERIFY_PUBLIC_PAGE_NOT_FOUND_OR_INVALID", metadata: { voucherCode } },
      { outcome: BookingSubmissionOutcome.FAILED, failureCode: "VALIDATION_ERROR", metadata },
    ],
  });
  try {
    const filters = { view: "system", query: voucherCode.slice(3).toUpperCase() };
    const owner = await getAdminLogsData({ ...filters, area: "owner" });
    assert.equal(owner.total, 2);
    assert.equal(owner.items.find((item) => item.sourceId === entries[0].id)?.voucherVerification?.voucherId, "test-id");
    assert.equal(owner.items.find((item) => item.sourceId === entries[0].id)?.voucherVerification?.voucherStatus, "Aktivní");
    assert.equal(owner.items.find((item) => item.sourceId === entries[1].id)?.voucherVerification?.code, voucherCode);
    const salon = await getAdminLogsData({ ...filters, area: "salon" });
    assert.equal(salon.items.some((item) => item.sourceType === "submission"), false);
  } finally {
    await prisma.bookingSubmissionLog.deleteMany({ where: { id: { in: entries.map((entry) => entry.id) } } });
  }
});

dbTest("admin logy používají české popisky voucheru a název kategorie služby", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = randomUUID();
  const actor = await prisma.adminUser.create({ data: { email: `admin-log-labels-${suffix}@example.com`, name: "Audit popisků", role: AdminRole.SALON } });
  const previousCategory = await prisma.serviceCategory.create({ data: { name: `Původní kategorie ${suffix}`, slug: `puvodni-${suffix}` } });
  const nextCategory = await prisma.serviceCategory.create({ data: { name: `Nová kategorie ${suffix}`, slug: `nova-${suffix}` } });
  const service = await prisma.service.create({ data: { categoryId: nextCategory.id, name: `Služba ${suffix}`, slug: `sluzba-${suffix}`, durationMinutes: 60 } });
  const voucher = await prisma.voucher.create({ data: { code: `AUDIT-${suffix}`, type: VoucherType.VALUE, originalValueCzk: 1000, remainingValueCzk: 1000 } });

  try {
    await prisma.serviceChangeLog.create({
      data: {
        serviceId: service.id,
        actorUserId: actor.id,
        operation: ServiceChangeOperation.UPDATE_OPERATIONAL_DETAILS,
        before: { categoryId: { categoryId: previousCategory.id, categoryName: previousCategory.name } },
        after: { categoryId: { categoryId: nextCategory.id, categoryName: nextCategory.name } },
      },
    });
    await prisma.voucherChangeLog.create({
      data: { voucherId: voucher.id, actorUserId: actor.id, operation: VoucherChangeOperation.UPDATE_OPERATIONAL_DETAILS, before: { purchaserNameChanged: false, purchaserEmailChanged: false }, after: { purchaserNameChanged: true, purchaserEmailChanged: true } },
    });

    await prisma.serviceCategory.delete({ where: { id: previousCategory.id } });

    const serviceLogs = await getAdminLogsData({ area: "salon", view: "events", source: "service", query: suffix });
    assert.equal(serviceLogs.items[0]?.description, `Kategorie: Původní kategorie ${suffix} → Nová kategorie ${suffix}`);
    const voucherLogs = await getAdminLogsData({ area: "salon", view: "events", source: "voucher", query: suffix });
    assert.equal(voucherLogs.items[0]?.description, "Jméno kupujícího: upraveno • E-mail kupujícího: upraveno");
  } finally {
    await prisma.voucherChangeLog.deleteMany({ where: { voucherId: voucher.id } });
    await prisma.serviceChangeLog.deleteMany({ where: { serviceId: service.id } });
    await prisma.voucher.delete({ where: { id: voucher.id } });
    await prisma.service.delete({ where: { id: service.id } });
    await prisma.serviceCategory.delete({ where: { id: nextCategory.id } });
    await prisma.adminUser.delete({ where: { id: actor.id } });
  }
});

dbTest("admin logy zobrazují každou změnu ceny služby právě jednou", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = randomUUID();
  const actor = await prisma.adminUser.create({ data: { email: `admin-price-log-${suffix}@example.com`, name: "Cenový audit", role: AdminRole.SALON } });
  const category = await prisma.serviceCategory.create({ data: { name: `Kategorie ceny ${suffix}`, slug: `kategorie-ceny-${suffix}` } });
  const service = await prisma.service.create({ data: { categoryId: category.id, name: `Služba ceny ${suffix}`, slug: `sluzba-ceny-${suffix}`, durationMinutes: 60 } });

  try {
    await prisma.servicePriceChangeLog.createMany({
      data: [
        { serviceId: service.id, changedByUserId: actor.id, oldPriceFromCzk: 1390, newPriceFromCzk: 1490 },
        { serviceId: service.id, changedByUserId: actor.id, oldPriceFromCzk: null, newPriceFromCzk: 1490 },
        { serviceId: service.id, changedByUserId: actor.id, oldPriceFromCzk: 1490, newPriceFromCzk: null },
      ],
    });
    await prisma.serviceChangeLog.create({
      data: {
        serviceId: service.id,
        actorUserId: actor.id,
        operation: ServiceChangeOperation.UPDATE_OPERATIONAL_DETAILS,
        before: { isActive: true },
        after: { isActive: false },
      },
    });

    const feed = await getAdminLogsData({ area: "salon", view: "events", source: "service", query: suffix });
    const priceChanges = feed.items.filter((item) => item.title === "Cena služby změněna");

    assert.equal(priceChanges.length, 3);
    assert.deepEqual(new Set(priceChanges.map((item) => item.description)), new Set([
      `${formatServicePrice(1390)} → ${formatServicePrice(1490)}`,
      `${formatServicePrice(null)} → ${formatServicePrice(1490)}`,
      `${formatServicePrice(1490)} → ${formatServicePrice(null)}`,
    ]));
    assert.equal(priceChanges.every((item) => item.actorLabel === actor.name && item.entityLabel === service.name && item.severity === "info"), true);
    assert.equal(feed.items.filter((item) => item.title === "Služba upravena").length, 1);
    assert.equal(feed.total, 4);
  } finally {
    await prisma.serviceChangeLog.deleteMany({ where: { serviceId: service.id } });
    await prisma.servicePriceChangeLog.deleteMany({ where: { serviceId: service.id } });
    await prisma.service.delete({ where: { id: service.id } });
    await prisma.serviceCategory.delete({ where: { id: category.id } });
    await prisma.adminUser.delete({ where: { id: actor.id } });
  }
});

dbTest("admin logy dávají provoznímu booking auditu přednost před stavem rezervace", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = randomUUID();
  const startsAt = new Date("2027-01-14T09:00:00.000Z");
  const endsAt = new Date("2027-01-14T10:00:00.000Z");
  const category = await prisma.serviceCategory.create({ data: { name: `Kategorie ${suffix}`, slug: `kategorie-${suffix}` } });
  const service = await prisma.service.create({ data: { categoryId: category.id, name: `Služba ${suffix}`, slug: `sluzba-${suffix}`, durationMinutes: 60 } });
  const slot = await prisma.availabilitySlot.create({ data: { startsAt, endsAt, status: "PUBLISHED", capacity: 1 } });
  const client = await prisma.client.create({ data: { fullName: `Klientka ${suffix}`, email: `admin-log-${suffix}@example.com`, phone: "+420777123456", isActive: true } });
  const booking = await prisma.booking.create({
    data: {
      clientId: client.id, slotId: slot.id, serviceId: service.id, status: BookingStatus.CONFIRMED, source: "WEB",
      clientNameSnapshot: client.fullName, clientEmailSnapshot: client.email!, clientPhoneSnapshot: client.phone,
      serviceNameSnapshot: service.name, serviceDurationMinutes: 60, servicePriceFromCzk: 1200,
      scheduledStartsAt: startsAt, scheduledEndsAt: endsAt,
    },
  });

  try {
    await prisma.bookingStatusHistory.createMany({
      data: [
        { bookingId: booking.id, status: BookingStatus.CONFIRMED, actorType: BookingActorType.USER, reason: "Potvrzeno administrátorkou", metadata: { source: "admin-booking-detail-v2", fromStatus: "PENDING", toStatus: "CONFIRMED" } },
        { bookingId: booking.id, status: BookingStatus.CONFIRMED, actorType: BookingActorType.USER, reason: "Individuální cena upravena", metadata: { source: "admin-booking-price-update-v1" } },
        { bookingId: booking.id, status: BookingStatus.CONFIRMED, actorType: BookingActorType.USER, reason: "Interní poznámka upravena", metadata: { source: "admin-booking-note-v1" } },
        { bookingId: booking.id, status: BookingStatus.CONFIRMED, actorType: BookingActorType.USER, reason: "Kontakt klientky upraven", metadata: { source: "admin-client-contact-update-v1" } },
        { bookingId: booking.id, status: BookingStatus.CONFIRMED, actorType: BookingActorType.USER, reason: "Platba upravena", metadata: { source: "admin-booking-payment-update-v1" } },
      ],
    });

    const [all, info, success] = await Promise.all([
      getAdminLogsData({ area: "salon", view: "events", source: "booking", query: suffix }),
      getAdminLogsData({ area: "salon", view: "events", source: "booking", query: suffix, severity: "info" }),
      getAdminLogsData({ area: "salon", view: "events", source: "booking", query: suffix, severity: "success" }),
    ]);
    assert.equal(all.items.find((item) => item.title === "Cena rezervace upravena")?.severity, "info");
    assert.deepEqual(new Set(info.items.map((item) => item.title)), new Set(["Cena rezervace upravena", "Interní poznámka upravena", "Kontakt klientky upraven", "Platba upravena"]));
    assert.deepEqual(success.items.map((item) => item.title), ["Rezervace potvrzena"]);
  } finally {
    await prisma.bookingStatusHistory.deleteMany({ where: { bookingId: booking.id } });
    await prisma.booking.delete({ where: { id: booking.id } });
    await prisma.client.delete({ where: { id: client.id } });
    await prisma.availabilitySlot.delete({ where: { id: slot.id } });
    await prisma.service.delete({ where: { id: service.id } });
    await prisma.serviceCategory.delete({ where: { id: category.id } });
  }
});

dbTest("admin event feed potlačí jen booking audit kanonického voucherového čerpání", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = randomUUID();
  const category = await prisma.serviceCategory.create({ data: { name: `Kategorie voucher feed ${suffix}`, slug: `voucher-feed-${suffix}` } });
  const service = await prisma.service.create({ data: { categoryId: category.id, name: `Služba voucher feed ${suffix}`, slug: `sluzba-voucher-feed-${suffix}`, durationMinutes: 60 } });
  const client = await prisma.client.create({ data: { fullName: `Klientka voucher feed ${suffix}`, email: `voucher-feed-${suffix}@example.com`, phone: "+420777123456", isActive: true } });
  const slots = await Promise.all([0, 1, 2].map((offset) => prisma.availabilitySlot.create({ data: { startsAt: new Date(`2027-02-0${offset + 1}T09:00:00.000Z`), endsAt: new Date(`2027-02-0${offset + 1}T10:00:00.000Z`), status: "PUBLISHED", capacity: 1 } })));
  const [voucher, secondVoucher, thirdVoucher] = await Promise.all([1, 2, 3].map((number) => prisma.voucher.create({ data: { code: `FEED-${number}-${suffix}`, type: VoucherType.VALUE, originalValueCzk: 500, remainingValueCzk: 500 } })));
  const bookings = await Promise.all(slots.map((slot, index) => prisma.booking.create({ data: {
    clientId: client.id, slotId: slot.id, serviceId: service.id, status: BookingStatus.COMPLETED, source: "WEB",
    clientNameSnapshot: client.fullName, clientEmailSnapshot: client.email!, clientPhoneSnapshot: client.phone, serviceNameSnapshot: service.name,
    serviceDurationMinutes: 60, servicePriceFromCzk: 1000, scheduledStartsAt: slot.startsAt, scheduledEndsAt: slot.endsAt,
    ...(index === 0 ? { finalPriceCzk: 1000 } : {}),
  } })));
  // Přechod přes lokální půlnoc (Europe/Prague): redemption je 31. 1., audit 1. 2.
  const canonicalRedemptionAt = new Date("2027-01-31T22:59:59.000Z");
  const duplicateAuditAt = new Date("2027-01-31T23:00:01.000Z");

  try {
    await prisma.voucherRedemption.createMany({ data: [
      { voucherId: voucher.id, bookingId: bookings[0].id, amountCzk: 500, redeemedAt: canonicalRedemptionAt },
      { voucherId: secondVoucher.id, bookingId: bookings[1].id, amountCzk: 300 },
      { voucherId: thirdVoucher.id, bookingId: bookings[2].id, amountCzk: 200 },
    ] });
    await prisma.bookingStatusHistory.createMany({ data: [
      { bookingId: bookings[0].id, status: BookingStatus.COMPLETED, actorType: BookingActorType.USER, reason: "Voucher uplatněn při dokončení návštěvy", metadata: { source: "admin-booking-complete-flow-v1", voucherCode: voucher.code }, createdAt: duplicateAuditAt },
      { bookingId: bookings[0].id, status: BookingStatus.COMPLETED, actorType: BookingActorType.USER, reason: "Platba zapsána při dokončení návštěvy", metadata: { source: "admin-booking-complete-flow-v1" } },
      { bookingId: bookings[0].id, status: BookingStatus.COMPLETED, actorType: BookingActorType.USER, reason: "Dokončeno" },
      { bookingId: bookings[1].id, status: BookingStatus.COMPLETED, actorType: BookingActorType.USER, reason: "Dokončeno" },
      { bookingId: bookings[1].id, status: BookingStatus.COMPLETED, actorType: BookingActorType.USER, reason: "Voucher uplatněn při dokončení návštěvy", metadata: { source: "admin-booking-complete-flow-v1", voucherCode: `LEGACY-${suffix}` } },
      { bookingId: bookings[0].id, status: BookingStatus.COMPLETED, actorType: BookingActorType.USER, reason: "Voucher uplatněn při dokončení návštěvy", metadata: { source: "legacy-completion-audit", voucherCode: voucher.code }, createdAt: duplicateAuditAt },
      { bookingId: bookings[1].id, status: BookingStatus.COMPLETED, actorType: BookingActorType.USER, reason: "Voucher uplatněn při dokončení návštěvy", metadata: { source: "admin-booking-complete-flow-v1", voucherCode: secondVoucher.code } },
      { bookingId: bookings[2].id, status: BookingStatus.COMPLETED, actorType: BookingActorType.USER, reason: "Voucher uplatněn při dokončení návštěvy", metadata: { source: "admin-booking-complete-flow-v1", voucherCode: thirdVoucher.code } },
      { bookingId: bookings[2].id, status: BookingStatus.COMPLETED, actorType: BookingActorType.USER, reason: "Dokončeno" },
      ...Array.from({ length: 51 }, (_, index) => ({
        bookingId: bookings[1].id,
        status: BookingStatus.COMPLETED,
        actorType: BookingActorType.USER,
        reason: `Novější událost ${index} ${suffix}`,
        createdAt: new Date(`2027-02-02T${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}:00.000Z`),
      })),
    ] });

    const [feed, firstPage, secondPage, redemptionDay, auditDay] = await Promise.all([
      getAdminLogsData({ area: "salon", view: "events", query: suffix }),
      getAdminLogsData({ area: "salon", view: "events", query: suffix, page: "1" }),
      getAdminLogsData({ area: "salon", view: "events", query: suffix, page: "2" }),
      getAdminLogsData({ area: "salon", view: "events", query: suffix, dateFrom: "2027-01-31", dateTo: "2027-01-31" }),
      getAdminLogsData({ area: "salon", view: "events", query: suffix, dateFrom: "2027-02-01", dateTo: "2027-02-01" }),
    ]);
    const allItems = [...firstPage.items, ...secondPage.items];
    assert.equal(feed.total, 63);
    assert.equal(allItems.length, feed.total);
    assert.equal(new Set(allItems.map((item) => item.id)).size, feed.total);
    assert.equal(secondPage.items.filter((item) => item.title === "Voucher uplatněn").length, 3);
    assert.equal(allItems.filter((item) => item.title === "Voucher uplatněn při dokončení návštěvy").length, 2);
    assert.equal(redemptionDay.items.filter((item) => item.title === "Voucher uplatněn").length, 1);
    assert.equal(auditDay.items.filter((item) => item.title === "Voucher uplatněn při dokončení návštěvy").length, 1);
    assert.equal(allItems.filter((item) => item.title === "Platba zaznamenána").length, 1);
    assert.equal(allItems.filter((item) => item.title === "Rezervace dokončena").length, 54);
    assert.equal(allItems.filter((item) => item.title === "Voucher uplatněn").every((item) => item.severity === "success"), true);
    assert.equal(allItems.find((item) => item.title === "Platba zaznamenána")?.severity, "info");
    assert.equal(allItems.filter((item) => item.title === "Rezervace dokončena").every((item) => item.severity === "success"), true);
    assert.equal(feed.items.every((item, index, items) => index === 0 || items[index - 1].occurredAt >= item.occurredAt), true);
  } finally {
    await prisma.bookingStatusHistory.deleteMany({ where: { bookingId: { in: bookings.map((booking) => booking.id) } } });
    await prisma.voucherRedemption.deleteMany({ where: { bookingId: { in: bookings.map((booking) => booking.id) } } });
    await prisma.booking.deleteMany({ where: { id: { in: bookings.map((booking) => booking.id) } } });
    await prisma.voucher.deleteMany({ where: { id: { in: [voucher.id, secondVoucher.id, thirdVoucher.id] } } });
    await prisma.availabilitySlot.deleteMany({ where: { id: { in: slots.map((slot) => slot.id) } } });
    await prisma.client.delete({ where: { id: client.id } });
    await prisma.service.delete({ where: { id: service.id } });
    await prisma.serviceCategory.delete({ where: { id: category.id } });
  }
});

dbTest("admin event feed zachová prázdný výsledek po SQL deduplikaci a filtrech", async () => {
  const [{ getAdminLogsData }] = await Promise.all([
    import("./admin-data"),
  ]);
  const query = `admin-log-empty-${randomUUID()}`;

  const [empty, error, lastPage] = await Promise.all([
    getAdminLogsData({ area: "salon", view: "events", source: "booking", query }),
    getAdminLogsData({ area: "salon", view: "events", source: "booking", query, severity: "error" }),
    getAdminLogsData({ area: "salon", view: "events", source: "booking", query, dateFrom: "2035-01-01", dateTo: "2035-01-01", page: "999" }),
  ]);

  for (const data of [empty, error, lastPage]) {
    assert.equal(data.total, 0);
    assert.deepEqual(data.items, []);
    assert.equal(data.page, 1);
    assert.equal(data.pageCount, 1);
  }
});

dbTest("admin logy filtrují a popisují oba lifecycle e-maily rezervace", async () => {
  const [{ prisma }, { getAdminLogsData, getEmailLogDetailData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = randomUUID();

  try {
    await prisma.emailLog.createMany({
      data: [
        {
          type: EmailLogType.BOOKING_RECEIVED,
          recipientEmail: `received-${suffix}@example.com`,
          subject: `Přijetí rezervace ${suffix}`,
          templateKey: "booking-confirmation-v1",
        },
        {
          type: EmailLogType.BOOKING_CONFIRMED,
          recipientEmail: `confirmed-${suffix}@example.com`,
          subject: `Potvrzení rezervace ${suffix}`,
          templateKey: "booking-approved-v1",
        },
      ],
    });

    const received = await getAdminLogsData({ area: "owner", view: "emails", query: suffix, emailType: EmailLogType.BOOKING_RECEIVED });
    const confirmed = await getAdminLogsData({ area: "owner", view: "emails", query: suffix, emailType: EmailLogType.BOOKING_CONFIRMED });
    const [receivedLog, confirmedLog] = await Promise.all([
      prisma.emailLog.findFirstOrThrow({ where: { recipientEmail: `received-${suffix}@example.com` }, select: { id: true } }),
      prisma.emailLog.findFirstOrThrow({ where: { recipientEmail: `confirmed-${suffix}@example.com` }, select: { id: true } }),
    ]);
    const [receivedDetail, confirmedDetail] = await Promise.all([
      getEmailLogDetailData(receivedLog.id),
      getEmailLogDetailData(confirmedLog.id),
    ]);

    assert.equal(received.items[0]?.title, `Přijetí rezervace ${suffix}`);
    assert.equal(confirmed.items[0]?.title, `Potvrzení rezervace ${suffix}`);
    assert.equal(receivedDetail?.typeLabel, "Přijetí rezervace");
    assert.equal(confirmedDetail?.typeLabel, "Potvrzení rezervace");
  } finally {
    await prisma.emailLog.deleteMany({ where: { subject: { contains: suffix } } });
  }
});

dbTest("Pozornost sjednocuje SQL ILIKE a Prisma contains pro speciální znaky", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = `admin-log-search-${randomUUID()}`;
  const cases = [
    {
      name: "procento",
      query: `${suffix}-percent%token`,
      subjects: [`${suffix}-percent%token`, `${suffix}-percent-middle-token`],
    },
    {
      name: "podtrzitko",
      query: `${suffix}-underscore_token`,
      subjects: [`${suffix}-underscore_token`, `${suffix}-underscoreXtoken`],
    },
    {
      name: "zpetne-lomitko",
      query: `${suffix}-slash\\token`,
      subjects: [`${suffix}-slashtoken`, `${suffix}-slash\\token`],
    },
    {
      name: "unik-procenta",
      query: `${suffix}-escaped\\%token`,
      subjects: [`${suffix}-escaped%token`, `${suffix}-escapedXtoken`],
    },
    {
      name: "unik-podtrzitka",
      query: `${suffix}-escaped\\_token`,
      subjects: [`${suffix}-escaped_token`, `${suffix}-escapedXtoken`],
    },
    {
      name: "bez-specialniho-znaku",
      query: `${suffix}-plain-token`,
      subjects: [`${suffix}-plain-token`],
    },
    {
      name: "bez-ohledu-na-velikost",
      query: `${suffix}-case-token`,
      subjects: [`${suffix}-CASE-TOKEN`],
    },
  ] as const;
  const createdIds: string[] = [];

  try {
    for (const [caseIndex, searchCase] of cases.entries()) {
      for (const [subjectIndex, subject] of searchCase.subjects.entries()) {
        const row = await prisma.emailLog.create({
          data: {
            type: EmailLogType.GENERIC,
            status: EmailLogStatus.FAILED,
            recipientEmail: `${caseIndex}-${subjectIndex}-${suffix}@example.test`,
            subject,
            templateKey: `admin-log-search-${searchCase.name}`,
            errorMessage: `Selhání ${suffix}`,
            createdAt: new Date(`2033-03-${String(caseIndex + 1).padStart(2, "0")}T${String(subjectIndex + 10).padStart(2, "0")}:00:00.000Z`),
          },
          select: { id: true },
        });
        createdIds.push(row.id);
      }
    }

    for (const searchCase of cases) {
      const sqlRows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id"
        FROM "EmailLog"
        WHERE "id" IN (${Prisma.join(createdIds)})
          AND "subject" ILIKE ${`%${searchCase.query}%`}
        ORDER BY "createdAt" DESC, "id" DESC
      `);
      const prismaRows = await prisma.emailLog.findMany({
        where: { id: { in: createdIds }, subject: { contains: searchCase.query, mode: "insensitive" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true },
      });

      // Tohle je záměrně přímé srovnání aktuálního SQL vzoru s Prisma contains.
      // Pokud by se jejich sémantika pro %, _, nebo \\ rozešla, regresní test selže.
      assert.deepEqual(new Set(prismaRows.map((row) => row.id)), new Set(sqlRows.map((row) => row.id)), searchCase.name);
      assert.ok(sqlRows.length > 0, `případ ${searchCase.name} musí mít výsledek`);

      const result = await getAdminLogsData({ area: "owner", view: "attention", source: "email", query: searchCase.query });
      assert.equal(result.total, sqlRows.length, searchCase.name);
      assert.equal(result.pageCount, 1, searchCase.name);
      assert.equal(result.items.length, sqlRows.length, searchCase.name);
      assert.equal(new Set(result.items.map((item) => item.emailLogId)).size, sqlRows.length, searchCase.name);
      assert.deepEqual(
        result.items.map((item) => item.emailLogId),
        sqlRows.map((row) => row.id),
        searchCase.name,
      );
      for (const item of result.items) {
        assert.ok(item.emailLogId);
        const matchingPrismaRows = await prisma.emailLog.count({
          where: { id: item.emailLogId, subject: { contains: searchCase.query, mode: "insensitive" } },
        });
        assert.equal(matchingPrismaRows, 1, `${searchCase.name}: reprezentant nesplňuje Prisma filtr`);
      }
    }

    const empty = await getAdminLogsData({ area: "owner", view: "attention", source: "email", query: `${suffix}-no-match` });
    assert.equal(empty.total, 0);
    assert.equal(empty.pageCount, 1);
    assert.deepEqual(empty.items, []);
  } finally {
    await prisma.emailLog.deleteMany({ where: { id: { in: createdIds } } });
  }
});

dbTest("E-maily a Technické stránkují více než 50 záznamů bez ztráty pořadí", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = `admin-log-pages-${randomUUID()}`;
  const count = 65;
  const start = new Date("2030-01-01T12:00:00.000Z").getTime();

  try {
    await Promise.all([
      prisma.emailLog.createMany({
        data: Array.from({ length: count }, (_, index) => ({
          type: EmailLogType.GENERIC,
          status: EmailLogStatus.SENT,
          recipientEmail: `${index}-${suffix}@example.test`,
          subject: `Zpráva ${suffix} ${index}`,
          templateKey: "admin-log-pagination-test",
          createdAt: new Date(start + index * 1_000),
        })),
      }),
      prisma.bookingSubmissionLog.createMany({
        data: Array.from({ length: count }, (_, index) => ({
          outcome: BookingSubmissionOutcome.FAILED,
          failureCode: "VALIDATION_ERROR",
          failureReason: `Zápis ${suffix} ${index}`,
          createdAt: new Date(start + index * 1_000),
        })),
      }),
    ]);

    for (const view of ["emails", "system"] as const) {
      const common = { area: "owner" as const, view, query: suffix };
      const first = await getAdminLogsData(common);
      const second = await getAdminLogsData({ ...common, page: "2" });
      const last = await getAdminLogsData({ ...common, page: "999" });

      assert.equal(first.total, count);
      assert.equal(first.pageCount, 2);
      assert.equal(first.items.length, 50);
      assert.equal(second.total, count);
      assert.equal(second.items.length, 15);
      assert.equal(last.page, 2);
      assert.deepEqual(last.items.map((item) => item.id), second.items.map((item) => item.id));
      assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, count);
      assert.equal(first.items.at(-1)!.occurredAt > second.items[0]!.occurredAt, true);
    }
  } finally {
    await Promise.all([
      prisma.emailLog.deleteMany({ where: { subject: { contains: suffix } } }),
      prisma.bookingSubmissionLog.deleteMany({ where: { failureReason: { contains: suffix } } }),
    ]);
  }
});

dbTest("Pozornost stránkuje incidenty bez načtení celé historie", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = `admin-attention-pages-${randomUUID()}`;
  const count = 65;
  const start = new Date("2031-01-01T12:00:00.000Z").getTime();

  try {
    await prisma.emailLog.createMany({
      data: Array.from({ length: count }, (_, index) => ({
        type: EmailLogType.GENERIC,
        status: EmailLogStatus.FAILED,
        recipientEmail: `${index}-${suffix}@example.test`,
        subject: `Incident ${suffix} ${index}`,
        templateKey: "admin-attention-pagination-test",
        createdAt: new Date(start + index * 1_000),
      })),
    });

    const first = await getAdminLogsData({ area: "owner", view: "attention", source: "email", query: suffix });
    const second = await getAdminLogsData({ area: "owner", view: "attention", source: "email", query: suffix, page: "2" });

    assert.equal(first.total, count);
    assert.equal(first.pageCount, 2);
    assert.equal(first.items.length, 50);
    assert.equal(first.items.every((item) => item.title.includes(suffix)), true);
    assert.equal(first.items.every((item) => item.severity === "error"), true);
    assert.equal(second.total, count);
    assert.equal(second.pageCount, 2);
    assert.equal(second.items.length, 15);
    assert.equal(second.items.every((item) => item.title.includes(suffix)), true);
    assert.equal(second.items.every((item) => item.severity === "error"), true);
    assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, count);
    assert.equal(first.items.at(-1)!.occurredAt > second.items[0]!.occurredAt, true);
  } finally {
    await prisma.emailLog.deleteMany({ where: { subject: { contains: suffix } } });
  }
});

dbTest("Pozornost stránkuje incident podle času posledního selhaného resendu", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = `admin-attention-resend-pages-${randomUUID()}`;
  const ordinaryCount = 55;
  const start = new Date("2032-01-01T12:00:00.000Z").getTime();
  const rootCreatedAt = new Date(start - 60_000);
  const resendCreatedAt = new Date(start + ordinaryCount * 1_000 + 60_000);

  const root = await prisma.emailLog.create({
    data: {
      type: EmailLogType.GENERIC,
      status: EmailLogStatus.FAILED,
      recipientEmail: `root-${suffix}@example.test`,
      subject: `Starý incident ${suffix}`,
      templateKey: "admin-attention-resend-pagination-test",
      errorMessage: "Původní selhání",
      createdAt: rootCreatedAt,
    },
  });
  const child = await prisma.emailLog.create({
    data: {
      type: EmailLogType.BOOKING_RECEIVED,
      status: EmailLogStatus.FAILED,
      recipientEmail: `resend-${suffix}@example.test`,
      subject: `Pozdější resend ${suffix}`,
      templateKey: "admin-attention-resend-pagination-test",
      errorMessage: "Selhání resendu",
      resendOfId: root.id,
      resendRootId: root.id,
      createdAt: resendCreatedAt,
    },
  });

  try {
    await prisma.emailLog.createMany({
      data: Array.from({ length: ordinaryCount }, (_, index) => ({
        type: EmailLogType.GENERIC,
        status: EmailLogStatus.FAILED,
        recipientEmail: `${index}-${suffix}@example.test`,
        subject: `Incident ${suffix} ${index}`,
        templateKey: "admin-attention-resend-pagination-test",
        errorMessage: "Selhání",
        createdAt: new Date(start + index * 1_000),
      })),
    });

    const first = await getAdminLogsData({ area: "owner", view: "attention", source: "email", query: suffix });

    assert.equal(first.total, ordinaryCount + 1);
    assert.equal(first.items.length, 50);
    assert.equal(first.items[0]?.emailLogId, child.id);
    assert.equal(first.items[0]?.occurredAt, resendCreatedAt.toISOString());

    const rootOnly = await getAdminLogsData({ area: "owner", view: "attention", source: "email", query: `Starý incident ${suffix}` });
    assert.equal(rootOnly.total, 1);
    assert.equal(rootOnly.pageCount, 1);
    assert.deepEqual(rootOnly.items.map((item) => item.emailLogId), [root.id]);

    const childOnly = await getAdminLogsData({
      area: "owner",
      view: "attention",
      source: "email",
      query: `Pozdější resend ${suffix}`,
      emailType: EmailLogType.BOOKING_RECEIVED,
      dateFrom: "2032-01-01",
      dateTo: "2032-01-01",
      severity: "error",
    });
    assert.equal(childOnly.total, 1);
    assert.equal(childOnly.pageCount, 1);
    assert.deepEqual(childOnly.items.map((item) => item.emailLogId), [child.id]);
    assert.equal(childOnly.items[0]?.title, `Pozdější resend ${suffix}`);

    const rootWithChildType = await getAdminLogsData({
      area: "owner",
      view: "attention",
      source: "email",
      query: `Starý incident ${suffix}`,
      emailType: EmailLogType.BOOKING_RECEIVED,
    });
    assert.equal(rootWithChildType.total, 0);
    assert.equal(rootWithChildType.pageCount, 1);
    assert.deepEqual(rootWithChildType.items, []);
  } finally {
    await prisma.emailLog.deleteMany({ where: { resendRootId: root.id } });
    await prisma.emailLog.deleteMany({ where: { subject: { contains: suffix } } });
  }
});

dbTest("refaktor logů zachová deduplikaci incidentu a OWNER/SALON scope", async () => {
  const [{ prisma }, { getAdminLogsData }] = await Promise.all([
    import("@/lib/prisma"),
    import("./admin-data"),
  ]);
  const suffix = `admin-log-refactor-${randomUUID()}`;

  const root = await prisma.emailLog.create({
    data: {
      type: EmailLogType.GENERIC,
      status: EmailLogStatus.FAILED,
      recipientEmail: `root-${suffix}@example.test`,
      subject: `Incident root ${suffix}`,
      templateKey: "admin-log-refactor-incident",
      errorMessage: "root failure",
    },
  });
  const child = await prisma.emailLog.create({
    data: {
      type: EmailLogType.GENERIC,
      status: EmailLogStatus.FAILED,
      recipientEmail: `child-${suffix}@example.test`,
      subject: `Incident child ${suffix}`,
      templateKey: "admin-log-refactor-incident",
      errorMessage: "child failure",
      resendOfId: root.id,
      resendRootId: root.id,
    },
  });
  const submission = await prisma.bookingSubmissionLog.create({
    data: {
      outcome: BookingSubmissionOutcome.FAILED,
      failureCode: "UNEXPECTED_ERROR",
      failureReason: `Kritická chyba ${suffix}`,
    },
  });

  try {
    const incident = await getAdminLogsData({ area: "owner", view: "attention", source: "email", query: suffix });
    assert.equal(incident.total, 1);
    assert.deepEqual(incident.items.map((item) => item.emailLogId), [child.id]);
    assert.ok(incident.attention.failed >= 1);

    const ownerSystem = await getAdminLogsData({ area: "owner", view: "system", source: "submission", query: suffix });
    const salonSystem = await getAdminLogsData({ area: "salon", view: "system", source: "submission", query: suffix });
    assert.equal(ownerSystem.total, 1);
    assert.equal(ownerSystem.items[0]?.severity, "error");
    assert.equal(salonSystem.total, 0);
    assert.equal(salonSystem.view, "events");
  } finally {
    await prisma.bookingSubmissionLog.delete({ where: { id: submission.id } });
    await prisma.emailLog.delete({ where: { id: child.id } });
    await prisma.emailLog.delete({ where: { id: root.id } });
  }
});
