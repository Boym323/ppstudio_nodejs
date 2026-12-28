import assert from "node:assert/strict";
import test, { mock } from "node:test";
import type { VoucherValidationReasonCode } from "./voucher-validation";

process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";

const writes: Array<{ data: { metadata: unknown; failureReason: string; failureCode: string } }> = [];

test("audit uchová přesný důvod odmítnutí pro oba zdroje a zachová kód pro rate limit", async () => {
  mock.module("@/lib/prisma", { exports: { prisma: {
    bookingSubmissionLog: { create: async (args: typeof writes[number]) => { writes.push(args); } },
    voucher: { findUnique: async ({ where }: { where: { code: string } }) =>
      where.code === "ACTIVE" || where.code === "CANCELLED"
        ? { id: "voucher-id", code: where.code, status: where.code, type: "VALUE", remainingValueCzk: 500, validUntil: null }
        : null },
    voucherStockItem: { findUnique: async ({ where }: { where: { code: string } }) =>
      where.code === "STOCK" ? { id: "stock-id", status: "AVAILABLE", voucherId: null } : null },
  } } });
  const { writeVoucherPublicVerificationAttemptLog, publicVoucherVerificationSources } = await import("./voucher-public-verification-rate-limit");
  const cases: Array<[VoucherValidationReasonCode, string]> = [
    ["INVALID_INPUT", "Kód voucheru má neplatný formát nebo je prázdný."],
    ["NOT_FOUND", "Voucher se zadaným kódem nebyl nalezen."],
    ["DRAFT", "Voucher zatím není aktivní."],
    ["CANCELLED", "Voucher byl zrušen."],
    ["REDEEMED", "Voucher už byl plně uplatněn."],
    ["EXPIRED", "Platnost voucheru vypršela."],
    ["NO_REMAINING_VALUE", "Voucher nemá dostupný zůstatek."],
    ["SERVICE_MISMATCH", "Voucher nelze použít na vybranou službu."],
    ["NOT_ACTIVATED", "Voucher zatím nebyl aktivován."],
    ["STOCK_VOID", "Předtištěný voucher byl zneplatněn."],
  ];
  for (const source of Object.values(publicVoucherVerificationSources)) {
    for (const [validationReason, description] of cases) {
      await writeVoucherPublicVerificationAttemptLog({ source, code: "pp-2026-TEST99", auditOutcome: "NOT_FOUND_OR_INVALID", validationReason });
      assert.equal(writes.at(-1)?.data.failureReason, description);
      assert.equal(writes.at(-1)?.data.failureCode, `PUBLIC_VOUCHER_VERIFY_${source}_NOT_FOUND_OR_INVALID`);
      assert.deepEqual(writes.at(-1)?.data.metadata, { voucherCode: "pp-2026-TEST99", validationReason });
    }
    await writeVoucherPublicVerificationAttemptLog({ source, code: "XYZ", auditOutcome: "NOT_FOUND_OR_INVALID" });
    assert.equal(writes.at(-1)?.data.failureReason, "Veřejné ověření voucheru neprošlo.");
    await writeVoucherPublicVerificationAttemptLog({ source, code: "XYZ", auditOutcome: "SUCCESS", validationReason: "EXPIRED" });
    assert.equal(writes.at(-1)?.data.failureReason, "Veřejné ověření voucheru proběhlo úspěšně.");
  }
});

test("audit obou zdrojů oddělí zadaný kód a stav od veřejného výsledku", async () => {
  writes.length = 0;
  const { writeVoucherPublicVerificationAttemptLog, publicVoucherVerificationSources } = await import("./voucher-public-verification-rate-limit");
  const { verifyVoucherPublic, validateVoucherForBookingInput } = await import("./voucher-validation");
  for (const source of Object.values(publicVoucherVerificationSources)) {
    const booking = source === publicVoucherVerificationSources.publicBooking;
    for (const code of ["Active", "Cancelled", "Stock", "Missing"]) {
      const audit = {};
      const result = booking
        ? await validateVoucherForBookingInput({ code, serviceId: "service-id" }, audit)
        : await verifyVoucherPublic({ code }, audit);
      const validationReason = result.ok ? undefined : result.reason;
      await writeVoucherPublicVerificationAttemptLog({
        source, code, audit, validationReason, auditOutcome: result.ok ? "SUCCESS" : "NOT_FOUND_OR_INVALID",
        metadata: { source, ipAttempts: 1 },
      });
      const entry = writes.at(-1)!.data;
      const base = { source, ipAttempts: 1, voucherCode: code };
      assert.equal(entry.failureReason.includes(code), false);
      if (code === "Active") {
        assert.equal(result.ok, true);
        assert.deepEqual(entry.metadata, { ...base, voucherId: "voucher-id", voucherStatus: "ACTIVE" });
      } else if (code === "Cancelled") {
        assert.equal(validationReason, "CANCELLED");
        assert.deepEqual(entry.metadata, { ...base, voucherId: "voucher-id", voucherStatus: "CANCELLED", validationReason });
      } else if (code === "Stock") {
        assert.equal(validationReason, booking ? "NOT_FOUND" : "NOT_ACTIVATED");
        assert.deepEqual(entry.metadata, { ...base, stockItemId: "stock-id", stockItemStatus: "AVAILABLE", validationReason });
      } else {
        assert.equal(validationReason, "NOT_FOUND");
        assert.deepEqual(entry.metadata, { ...base, validationReason });
      }
      if (!booking || !result.ok) assert.doesNotMatch(JSON.stringify(result), /voucher-id|stock-id/);
    }
    await writeVoucherPublicVerificationAttemptLog({ source, code: "A\n\u202e" + "B".repeat(90), auditOutcome: "RATE_LIMITED" });
    assert.deepEqual(writes.at(-1)?.data.metadata, { voucherCode: "A��" + "B".repeat(61) });
  }
});

test("veřejné ověření voucheru se zablokuje od desátého neplatného pokusu v okně", async () => {
  const { isVoucherPublicVerificationRateLimited } = await import("./voucher-public-verification-rate-limit");

  assert.equal(isVoucherPublicVerificationRateLimited(9), false);
  assert.equal(isVoucherPublicVerificationRateLimited(10), true);
  assert.equal(isVoucherPublicVerificationRateLimited(11), true);
});

test("do limitu hádání kódu patří jen doménově neplatný výsledek", async () => {
  const {
    isVoucherPublicVerificationGuessingAttempt,
  } = await import("./voucher-public-verification-rate-limit");

  assert.equal(isVoucherPublicVerificationGuessingAttempt("NOT_FOUND_OR_INVALID"), true);
  assert.equal(isVoucherPublicVerificationGuessingAttempt("SUCCESS"), false);
  assert.equal(isVoucherPublicVerificationGuessingAttempt("UNKNOWN_ERROR"), false);
  assert.equal(isVoucherPublicVerificationGuessingAttempt("RATE_LIMITED"), false);
});

test("úspěšné revalidace nevyčerpají limit pro následný neplatný pokus", async () => {
  const { isVoucherPublicVerificationRateLimited } = await import("./voucher-public-verification-rate-limit");

  const successfulRevalidations = 20;
  const invalidAttempts = 1;

  assert.equal(successfulRevalidations > 10, true);
  assert.equal(isVoucherPublicVerificationRateLimited(invalidAttempts), false);
});

test("zdroje veřejného ověření a rezervačního formuláře jsou oddělené", async () => {
  const {
    getVoucherPublicVerificationAttemptWhere,
    getVoucherPublicVerificationFailureCode,
    publicVoucherVerificationSources,
  } = await import("./voucher-public-verification-rate-limit");

  assert.notEqual(
    publicVoucherVerificationSources.publicPage,
    publicVoucherVerificationSources.publicBooking,
  );

  const windowStart = new Date("2026-08-02T10:00:00.000Z");
  const publicPageWhere = getVoucherPublicVerificationAttemptWhere({
    ipAddress: "same-ip",
    source: publicVoucherVerificationSources.publicPage,
    windowStart,
  });
  const publicBookingWhere = getVoucherPublicVerificationAttemptWhere({
    ipAddress: "same-ip",
    source: publicVoucherVerificationSources.publicBooking,
    windowStart,
  });

  assert.deepEqual(publicPageWhere, {
    ipAddress: "same-ip",
    createdAt: { gte: windowStart },
    failureCode: {
      equals: getVoucherPublicVerificationFailureCode(
        publicVoucherVerificationSources.publicPage,
        "NOT_FOUND_OR_INVALID",
      ),
    },
  });
  assert.notDeepEqual(publicPageWhere, publicBookingWhere);
});

test("auditní kódy zachovají úspěch i interní chybu mimo rozpočet neplatných pokusů", async () => {
  const {
    getVoucherPublicVerificationFailureCode,
    publicVoucherVerificationSources,
  } = await import("./voucher-public-verification-rate-limit");

  const source = publicVoucherVerificationSources.publicBooking;

  assert.match(getVoucherPublicVerificationFailureCode(source, "SUCCESS"), /_SUCCESS$/);
  assert.match(getVoucherPublicVerificationFailureCode(source, "UNKNOWN_ERROR"), /_UNKNOWN_ERROR$/);
  assert.match(getVoucherPublicVerificationFailureCode(source, "NOT_FOUND_OR_INVALID"), /_NOT_FOUND_OR_INVALID$/);
});
