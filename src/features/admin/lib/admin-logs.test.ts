import "dotenv/config";

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { BookingStatus, BookingSubmissionOutcome } from "@/generated/prisma/browser";

import {
  buildBookingHistoryWhere,
  buildAvailabilityAuditWhere,
  buildEmailLogWhere,
  buildVoucherWhere,
  getBookingSubmissionPresentation,
  getVoucherVerificationActorLabel,
  getSubmissionLogDescription,
  getVoucherVerificationTechnicalCode,
  getBookingHistoryPresentation,
  getAdminLogPageMeta,
  getAdminLogCandidatePlan,
  filterDuplicateVoucherCompletionAudits,
  getEmailDeliveryFailureWhere,
  getEmailDeliveryIncidentRootWhere,
  getEmailDetailFinalStatus,
  getUnresolvedEmailDeliveryFailureWhere,
  getUnresolvedEmailDeliveryIncidentRootWhere,
  getEmailLogSeverity,
  isCriticalBookingSubmission,
  normalizeAdminLogView,
  sortAndPageAdminLogItems,
  withBookingSubmissionSeverity,
  withEmailLogScope,
  type AdminLogItem,
} from "./data/email-logs";
import { buildAdminLogsSearchParams } from "./admin-logs-url";
import { auditChangeDescription } from "./data/email-logs";

test("systémové záznamy zobrazí známá pole a přiznají chybějící příčinu", () => {
  assert.equal(getSubmissionLogDescription("VALIDATION_ERROR", "Formulář potřebuje doplnit nebo opravit.", { fieldErrors: { email: "Neplatný e-mail", phone: "Neplatný telefon", unknown: "citlivý údaj" } }), "Formulář potřebuje opravit: e-mail, telefon.");
  assert.equal(getSubmissionLogDescription("VALIDATION_ERROR", "Formulář potřebuje doplnit nebo opravit.", null), "Formulář potřebuje doplnit nebo opravit.");
  assert.match(getSubmissionLogDescription("UNEXPECTED_ERROR", "Chyba.", null) ?? "", /Přesná příčina není/);
  assert.match(getSubmissionLogDescription("PUBLIC_VOUCHER_VERIFY_PUBLIC_PAGE_NOT_FOUND_OR_INVALID", null, null) ?? "", /Přesný důvod není/);
  assert.equal(getVoucherVerificationTechnicalCode("PUBLIC_VOUCHER_VERIFY_PUBLIC_PAGE_NOT_FOUND_OR_INVALID", { validationReason: "NOT_ACTIVATED" }), "Ověření voucheru: neaktivovaný voucher (ověřovací stránka)");
  assert.equal(getVoucherVerificationTechnicalCode("PUBLIC_VOUCHER_VERIFY_PUBLIC_PAGE_NOT_FOUND_OR_INVALID", { validationReason: "neznámý" }), "Ověření voucheru: voucher nenalezen nebo neplatný (ověřovací stránka)");
});

test("veřejné ověření rozlišuje správce, nepřihlášeného a chybějící údaje", () => {
  assert.equal(getVoucherVerificationActorLabel({ actor: { kind: "admin", name: "Správce" } }), "Přihlášený správce: Správce");
  assert.equal(getVoucherVerificationActorLabel({ actor: { kind: "anonymous" } }), "Bez platného přihlášení do administrace");
  assert.equal(getVoucherVerificationActorLabel({ actor: { kind: "unknown" } }), "Přihlášení se nepodařilo ověřit");
  assert.equal(getVoucherVerificationActorLabel(null), "Přihlášení nebylo zaznamenáno");
});

test("změny veřejného obsahu služby popisují názvy srozumitelně i pro starší záznamy", () => {
  assert.equal(
    auditChangeDescription({ publicContentFields: [] }, { publicContentFields: ["seoDescription", "description"] }),
    "Veřejný obsah upraven: SEO popis, popis služby",
  );
  assert.equal(
    auditChangeDescription({ publicContentFields: [] }, { publicContentFields: ["unknownField"] }),
    "Veřejný obsah upraven: další veřejný obsah",
  );
});

function item(id: string, occurredAt: string): AdminLogItem {
  return { id, occurredAt, category: "event", severity: "info", title: id, description: null, actorLabel: null, entityLabel: null, entityHref: null, sourceType: "booking", sourceId: id, primaryAction: null };
}

test("potlačí jen booking audit kanonicky doloženého uplatnění voucheru", () => {
  const duplicate = {
    bookingId: "booking-1",
    reason: "Voucher uplatněn při dokončení návštěvy",
    metadata: { source: "admin-booking-complete-flow-v1", voucherCode: "VOUCHER-1" },
  };
  const legacy = { ...duplicate, bookingId: "booking-2", metadata: { ...duplicate.metadata, voucherCode: "LEGACY" } };
  const differentVoucher = { ...duplicate, bookingId: "booking-1", metadata: { ...duplicate.metadata, voucherCode: "VOUCHER-2" } };
  const completion = { bookingId: "booking-1", reason: "Dokončeno", metadata: { source: "admin-booking-detail-v2" } };

  assert.deepEqual(
    filterDuplicateVoucherCompletionAudits([duplicate, legacy, differentVoucher, completion], [
      { bookingId: "booking-1", voucher: { code: "VOUCHER-1" } },
      { bookingId: "booking-1", voucher: { code: "VOUCHER-2" } },
    ]),
    [legacy, completion],
  );
});

test("neplatný, skrytý a technický SALON view se normalizují na events", () => {
  assert.equal(normalizeAdminLogView("unknown", "owner"), "events");
  assert.equal(normalizeAdminLogView("automation", "owner"), "events");
  assert.equal(normalizeAdminLogView("automation", "salon"), "events");
  assert.equal(normalizeAdminLogView("system", "salon"), "events");
});

test("systémová závažnost omezuje dotaz už před stránkováním", () => {
  const errorWhere = withBookingSubmissionSeverity({}, "error");
  const warningWhere = withBookingSubmissionSeverity({}, "warning");
  assert.match(JSON.stringify(errorWhere), /UNKNOWN_ERROR/);
  assert.match(JSON.stringify(errorWhere), /ADMIN_LOGIN_/);
  assert.deepEqual(warningWhere, { AND: [{}, { id: "__no_match__" }] });
});

test("BookingSubmissionLog rozlišuje booking, login, aktivaci, voucher a recovery", () => {
  assert.deepEqual(
    getBookingSubmissionPresentation({ outcome: BookingSubmissionOutcome.FAILED, failureCode: "ADMIN_LOGIN_INVALID_CREDENTIALS" }),
    { title: "Přihlášení administrátora", severity: "info", entityFallback: "Administrace", needsAttention: false },
  );
  assert.equal(getBookingSubmissionPresentation({ outcome: BookingSubmissionOutcome.SUCCESS, failureCode: "ADMIN_INVITE_ACTIVATION_SUCCESS" }).title, "Aktivace přístupu");
  assert.equal(getBookingSubmissionPresentation({ outcome: BookingSubmissionOutcome.FAILED, failureCode: "PUBLIC_VOUCHER_VERIFY_PUBLIC_PAGE_NOT_FOUND_OR_INVALID" }).title, "Veřejné ověření voucheru");
  assert.equal(getBookingSubmissionPresentation({ outcome: BookingSubmissionOutcome.SUCCESS, failureCode: "ADMIN_RECOVERY_OWNER_RESTORED" }).title, "Obnova administrátora");
  assert.equal(getBookingSubmissionPresentation({ outcome: BookingSubmissionOutcome.FAILED, failureCode: "VALIDATION_ERROR" }).title, "Odeslání rezervace selhalo");
  assert.equal(getBookingSubmissionPresentation({ outcome: BookingSubmissionOutcome.SUCCESS, failureCode: null }).title, "Rezervační formulář úspěšně zpracován");
});

test("historie rezervace rozlišuje změny stavu od provozního auditu", () => {
  assert.deepEqual(
    getBookingHistoryPresentation({
      status: BookingStatus.CONFIRMED,
      reason: "Potvrzeno administrátorkou",
      metadata: { source: "admin-booking-detail-v2", fromStatus: "PENDING", toStatus: "CONFIRMED" },
    }),
    { title: "Rezervace potvrzena", severity: "success", description: "Potvrzeno administrátorkou" },
  );
  assert.deepEqual(
    getBookingHistoryPresentation({
      status: BookingStatus.CONFIRMED,
      reason: "Individuální cena upravena",
      metadata: { source: "admin-booking-price-update-v1" },
    }),
    { title: "Cena rezervace upravena", severity: "info", description: "Individuální cena upravena" },
  );
  for (const [source, reason, title] of [
    ["admin-booking-note-v1", "Interní poznámka upravena", "Interní poznámka upravena"],
    ["admin-client-contact-update-v1", "Kontakt klientky upraven", "Kontakt klientky upraven"],
    ["admin-booking-payment-update-v1", "Platba upravena", "Platba upravena"],
  ] as const) {
    const presentation = getBookingHistoryPresentation({ status: BookingStatus.CONFIRMED, reason, metadata: { source } });
    assert.equal(presentation.title, title);
    assert.equal(presentation.severity, "info");
  }
});

test("historie rezervace zachovává prezentaci terminalních změn stavu", () => {
  for (const [status, title, severity] of [
    [BookingStatus.CANCELLED, "Rezervace zrušena", "info"],
    [BookingStatus.COMPLETED, "Rezervace dokončena", "success"],
    [BookingStatus.NO_SHOW, "Klientka nedorazila", "warning"],
  ] as const) {
    const presentation = getBookingHistoryPresentation({ status, reason: null, metadata: { source: "admin-booking-detail-v2" } });
    assert.equal(presentation.title, title);
    assert.equal(presentation.severity, severity);
  }
});

test("Pozornost odmítá běžný šum a přijímá jen skutečné systémové chyby", () => {
  for (const code of ["ADMIN_LOGIN_INVALID_CREDENTIALS", "ADMIN_LOGIN_RATE_LIMITED", "VALIDATION_ERROR", "RATE_LIMITED", "PUBLIC_VOUCHER_VERIFY_PUBLIC_PAGE_NOT_FOUND_OR_INVALID"]) {
    assert.equal(isCriticalBookingSubmission(code), false, code);
  }
  for (const code of ["TEMPORARY_FAILURE", "SCHEMA_MISMATCH", "UNEXPECTED_ERROR", "PUBLIC_VOUCHER_VERIFY_PUBLIC_PAGE_UNKNOWN_ERROR"]) {
    assert.equal(isCriticalBookingSubmission(code), true, code);
  }
});

test("query builder EmailLog hledá před take v dostupných polích", () => {
  const where = buildEmailLogWhere("jana");
  assert.deepEqual(where.OR?.[0], { recipientEmail: { contains: "jana", mode: "insensitive" } });
  assert.deepEqual(where.OR?.[1], { subject: { contains: "jana", mode: "insensitive" } });
});

test("Pozornost zahrnuje transportní i provider delivery failures bez duplicit", () => {
  const staleBefore = new Date("2026-07-23T10:00:00.000Z");
  const where = withEmailLogScope({}, "attention", "all", staleBefore);
  const attention = (where.AND as object[])[1];
  assert.deepEqual(attention, { OR: [
    getUnresolvedEmailDeliveryFailureWhere(),
    { OR: [
      { trackingComplainedAt: { not: null } },
      { trackingLastEvent: "email.delivery_delayed", trackingDeliveredAt: null, trackingOpenedAt: null, trackingClickedAt: null },
    ] },
    { status: "PENDING", attemptCount: { gt: 0 }, processingStartedAt: null },
    { status: "PENDING", processingStartedAt: { lt: staleBefore } },
  ] });
});

test("complaint zůstává warningem v Pozornosti mimo počet delivery failures", () => {
  const staleBefore = new Date("2026-07-23T10:00:00.000Z");
  const attention = withEmailLogScope({}, "attention", "all", staleBefore);

  assert.deepEqual(getEmailDeliveryFailureWhere().OR, [
    { status: "FAILED" },
    { trackingBouncedAt: { not: null } },
    { trackingFailedAt: { not: null } },
    { trackingSuppressedAt: { not: null } },
  ]);
  assert.match(JSON.stringify(attention), /trackingComplainedAt/);
  const complaintStatus = getEmailDetailFinalStatus({
    status: "SENT",
    sentAt: new Date("2026-07-23T10:00:00.000Z"),
    processingStartedAt: null,
    attemptCount: 0,
    nextAttemptAt: null,
    updatedAt: new Date("2026-07-23T10:02:00.000Z"),
    trackingLastEvent: "email.complained",
    trackingClickedAt: null,
    trackingOpenedAt: null,
    trackingDeliveredAt: new Date("2026-07-23T10:00:00.000Z"),
    trackingBouncedAt: null,
    trackingComplainedAt: new Date("2026-07-23T10:02:00.000Z"),
    trackingFailedAt: null,
    trackingSuppressedAt: null,
  });

  assert.equal(complaintStatus.label, "Nahlášeno jako spam");
  assert.doesNotMatch(complaintStatus.label, /Nedoručeno/);
});

test("aktivní delivery failure vyžaduje neuzavřený explicitní resend chain", () => {
  assert.deepEqual(getUnresolvedEmailDeliveryFailureWhere(), {
    AND: [
      getEmailDeliveryFailureWhere(),
      { OR: [
        { resendRootId: null, incidentResolvedAt: null },
        { resendRoot: { is: { incidentResolvedAt: null } } },
      ] },
    ],
  });
});

test("aktivní delivery incidenty se čtou pouze přes neuzavřené stabilní rooty", () => {
  assert.deepEqual(getUnresolvedEmailDeliveryIncidentRootWhere(), {
    AND: [
      getEmailDeliveryIncidentRootWhere(),
      { incidentResolvedAt: null },
    ],
  });
});

test("severity e-mailu dává delivery state přednost před SENT", () => {
  const base = {
    trackingLastEvent: null,
    trackingClickedAt: null,
    trackingOpenedAt: null,
    trackingDeliveredAt: null,
    trackingBouncedAt: null,
    trackingComplainedAt: null,
    trackingFailedAt: null,
    trackingSuppressedAt: null,
    processingStartedAt: null,
    attemptCount: 1,
    staleBefore: new Date("2026-07-23T10:00:00.000Z"),
  };

  assert.equal(getEmailLogSeverity({ ...base, status: "SENT" }), "success");
  assert.equal(getEmailLogSeverity({ ...base, status: "SENT", trackingDeliveredAt: new Date() }), "success");
  assert.equal(getEmailLogSeverity({ ...base, status: "SENT", trackingBouncedAt: new Date() }), "error");
  assert.equal(getEmailLogSeverity({ ...base, status: "FAILED" }), "error");
  assert.equal(getEmailLogSeverity({ ...base, status: "SENT", trackingLastEvent: "email.delivery_delayed" }), "warning");
});

test("query builder booking historie hledá v důvodu, poznámce a rezervaci", () => {
  const where = buildBookingHistoryWhere("abc");
  assert.deepEqual(where.OR?.[0], { reason: { contains: "abc", mode: "insensitive" } });
  assert.deepEqual(where.OR?.[1], { note: { contains: "abc", mode: "insensitive" } });
});

test("query builder auditu dostupnosti hledá den, zdroj, operaci i autora", () => {
  const where = buildAvailabilityAuditWhere("Pavlína");
  assert.equal(where.OR?.length, 4);
  assert.deepEqual(where.OR?.[3], { actorUser: { is: { name: { contains: "Pavlína", mode: "insensitive" } } } });
});

test("query builder voucheru hledá kód, jména a e-mail", () => {
  const where = buildVoucherWhere("dar");
  assert.equal(where.OR?.length, 4);
  assert.deepEqual(where.OR?.[2], { purchaserEmail: { contains: "dar", mode: "insensitive" } });
});

test("globální pořadí a druhá stránka fungují přes více zdrojů", () => {
  const items = Array.from({ length: 120 }, (_, index) => item(index % 2 ? `voucher:${index}` : `booking:${index}`, new Date(Date.UTC(2026, 0, 1, 0, 0, 120 - index)).toISOString()));
  const first = sortAndPageAdminLogItems(items, 1);
  const second = sortAndPageAdminLogItems(items, 2);
  assert.equal(first.length, 50);
  assert.equal(second.length, 50);
  assert.equal(first.at(-1)!.occurredAt > second[0]!.occurredAt, true);
  assert.equal(new Set([...first, ...second].map((entry) => entry.id)).size, 100);
});

test("shodný čas používá stabilní source-prefixed ID", () => {
  const time = "2026-07-23T10:00:00.000Z";
  assert.deepEqual(sortAndPageAdminLogItems([item("booking:a", time), item("voucher:z", time), item("email:m", time)], 1).map((entry) => entry.id), ["voucher:z", "email:m", "booking:a"]);
});

test("přesný total určuje pageCount, rozsah i normalizaci stránky", () => {
  assert.deepEqual(getAdminLogPageMeta(137, 2), { page: 2, pageCount: 3, rangeStart: 51, rangeEnd: 100 });
  assert.deepEqual(getAdminLogPageMeta(137, 99), { page: 3, pageCount: 3, rangeStart: 101, rangeEnd: 137 });
  assert.equal(getAdminLogPageMeta(137, Number.NaN).page, 1);
});

test("extrémní stránka se clampne před výpočtem kandidátního take", () => {
  assert.deepEqual(getAdminLogCandidatePlan(137, 100_000), {
    page: 3,
    pageCount: 3,
    rangeStart: 101,
    rangeEnd: 137,
    offset: 100,
    take: 151,
  });
});

test("read-model používá bounded kandidáty a databázovou voucher deduplikaci", async () => {
  const source = await readFile(new URL("./data/email-logs.ts", import.meta.url), "utf8");
  for (const whereName of ["emailWhere", "bookingHistoryWhere", "rescheduleWhere", "voucherWhere", "voucherChangeWhere", "serviceChangeWhere", "servicePriceChangeWhere", "siteSettingsChangeWhere", "availabilityWhere", "adminUserAuditWhere", "submissionWhere"]) {
    if (whereName === "bookingHistoryWhere") continue;
    assert.match(source, new RegExp(`findMany\\(\\{\\s*where:\\s*${whereName}\\b`));
  }
  assert.ok(source.includes("findMany({ where: redemptionWhere"));
  assert.ok(source.includes("countDeduplicatedBookingHistory({ query, dateFrom, dateTo, severity })"));
  assert.ok(source.includes("findDeduplicatedBookingHistoryIds({ query, dateFrom, dateTo, severity, take: candidateTake })"));
  assert.ok(source.includes("const eventMeta = exactEventTotal === null ? null : getAdminLogCandidatePlan(exactEventTotal, requestedPage)"));
  assert.ok(source.includes("where: { id: { in: bookingHistoryCandidateIds } }"));
  assert.ok(source.includes('const exactSimpleTotal = safeView === "emails" || safeView === "system"'));
  assert.ok(source.includes("const deduplicatedTotal = exactAttentionTotal ?? exactEventTotal ?? exactSimpleTotal ?? visible.length"));
  assert.ok(source.includes("...(simpleCandidateTake ? { take: simpleCandidateTake } : {})"));
  assert.ok(source.includes('safeView === "emails" && emailActive ? prisma.emailLog.count'));
  assert.ok(source.includes('safeView === "system" && adminAuditActive ? prisma.adminUserAuditEvent.count'));
  assert.ok(source.includes('safeView === "system" && submissionActive ? prisma.bookingSubmissionLog.count'));
  assert.equal(source.includes("where: { OR: candidateVoucherIdentities }"), false);
  assert.equal(source.includes("voucherCompletionAudits.flatMap"), false);
  assert.equal(source.includes("requestedOffset + adminLogPageSize"), false);
  assert.ok(source.includes('const attentionHealthActive = safeView === "attention"'));
  assert.ok(source.includes("attentionHealthActive || ownerQueueHealthActive ? prisma.emailLog.count"));
});

test("stará email-log route přesměruje na pohled emails", async () => {
  const source = await readFile(new URL("../../../app/(admin)/admin/email-logy/page.tsx", import.meta.url), "utf8");
  assert.ok(source.includes('redirect("/admin/logy?view=emails")'));
});

test("mobilní search zachová filtry relevantní pro pohled a resetuje stránku", () => {
  const filters = { query: "původní", severity: "error" as const, source: "booking" as const, emailType: "BOOKING_CONFIRMED" as const, dateFrom: "2026-08-01", dateTo: "2026-08-15" };
  const events = buildAdminLogsSearchParams("events", filters, { query: "nový dotaz" });
  assert.deepEqual(Object.fromEntries(events), { view: "events", query: "nový dotaz", severity: "error", source: "booking", dateFrom: "2026-08-01", dateTo: "2026-08-15" });
  assert.equal(events.has("page"), false);
  assert.equal(buildAdminLogsSearchParams("events", filters, { page: "3" }).get("page"), "3");

  const emails = buildAdminLogsSearchParams("emails", filters, { query: "nový dotaz" });
  assert.equal(emails.get("emailType"), "BOOKING_CONFIRMED");
  assert.equal(emails.has("source"), false);

  const attention = buildAdminLogsSearchParams("attention", filters, { source: undefined, emailType: undefined });
  assert.equal(attention.has("source"), false);
  assert.equal(attention.has("emailType"), false);

  const desktop = buildAdminLogsSearchParams("system", filters, { query: "nový dotaz" });
  assert.equal(desktop.get("source"), "booking");
  const mobile = buildAdminLogsSearchParams("system", filters, { query: "nový dotaz" });
  assert.deepEqual(Object.fromEntries(mobile), Object.fromEntries(desktop));
});

test("mobilní drawer zachová view a formuláře neposílají page", async () => {
  const source = await readFile(new URL("../components/admin-logs-page.tsx", import.meta.url), "utf8");
  assert.ok(source.includes('name="view" value={data.view}'));
  assert.ok(source.includes("buildAdminLogsSearchParams(data.view, data.filters)"));
  assert.ok(source.includes('value="availability">Dostupnost'));
  assert.ok(source.includes("Technický stav e-mailové fronty"));
});

test("veřejný booking rate-limit používá vlastní atomické scopes", async () => {
  const source = await readFile(new URL("../../booking/actions/create-public-booking.ts", import.meta.url), "utf8");
  for (const scope of ["public-booking-ip", "public-booking-email-failure"]) {
    assert.ok(source.includes(`"${scope}"`), scope);
  }
  assert.ok(source.includes("consumeAtomicRateLimit"));
});
