"use server";

import { logSafeServerError } from "@/lib/logging/server-error";
import { headers } from "next/headers";

import { validateVoucherForBookingInput, type VoucherVerificationAudit } from "@/features/vouchers/lib/voucher-validation";
import {
  consumeVoucherPublicVerificationRateLimit,
  getVoucherPublicVerificationMetadata,
  releaseVoucherPublicVerificationReservation,
  publicVoucherVerificationSources,
  writeVoucherPublicVerificationAttemptLog,
} from "@/features/vouchers/lib/voucher-public-verification-rate-limit";
import { toPublicBookingVoucherValidationSuccess } from "@/features/booking/lib/public-booking-voucher-presentation";

/**
 * Vrací pouze údaje potřebné pro veřejný rezervační formulář. Výsledek slouží
 * výhradně k UX; booking engine voucher při odeslání vždy ověřuje znovu.
 */
export async function validatePublicBookingVoucherAction(input: {
  code: string;
  serviceId: string;
}) {
  const requestHeaders = await headers();
  const requestMetadata = getVoucherPublicVerificationMetadata(requestHeaders);
  const source = publicVoucherVerificationSources.publicBooking;
  const audit: VoucherVerificationAudit = {};
  const attempt = { source, ...requestMetadata, code: input.code, audit };
  const rateLimit = await consumeVoucherPublicVerificationRateLimit({
    ipAddress: requestMetadata.ipAddress,
    source,
  });

  const ipAttempts = rateLimit.attempts;
  if (rateLimit.failure === "fingerprint-unavailable") {
    await writeVoucherPublicVerificationAttemptLog({
      auditOutcome: "FINGERPRINT_UNAVAILABLE",
      ...attempt,
      metadata: { source },
    });
    return { ok: false as const, reason: "RATE_LIMIT_UNAVAILABLE" as const };
  }
  if (!rateLimit.allowed) {
    await writeVoucherPublicVerificationAttemptLog({
      auditOutcome: "RATE_LIMITED",
      ...attempt,
      metadata: { ipAttempts, source },
    });

    return { ok: false as const, reason: "RATE_LIMITED" as const };
  }

  try {
    const result = await validateVoucherForBookingInput(input, audit);

    await writeVoucherPublicVerificationAttemptLog({
      auditOutcome: result.ok ? "SUCCESS" : "NOT_FOUND_OR_INVALID",
      validationReason: result.ok ? undefined : result.reason,
      ...attempt,
      metadata: { ipAttempts, source },
    });

    if (!result.ok) {
      return {
        ok: false as const,
        reason: result.reason,
        serviceNameSnapshot: result.serviceNameSnapshot,
      };
    }

    await releaseVoucherPublicVerificationReservation(rateLimit.reservationId);
    return toPublicBookingVoucherValidationSuccess(result);
  } catch (error) {
    await logSafeServerError("Public booking voucher validation failed", error);

    await writeVoucherPublicVerificationAttemptLog({
      auditOutcome: "UNKNOWN_ERROR",
      ...attempt,
      metadata: { ipAttempts, source },
    });

    await releaseVoucherPublicVerificationReservation(rateLimit.reservationId);

    return { ok: false as const, reason: "UNKNOWN_ERROR" as const };
  }
}
