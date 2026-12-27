"use server";

import { logSafeServerError } from "@/lib/logging/server-error";
import { BookingSubmissionOutcome, Prisma } from "@/generated/prisma/client";
import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";
import { z } from "zod";

import { getTrustedClientIp, shouldRequireTrustedClientIp } from "@/lib/http/trusted-client-ip";
import { prisma } from "@/lib/prisma";
import { consumeAtomicRateLimit, releaseAtomicRateLimitReservation } from "@/lib/security/atomic-rate-limit";
import {
  BOOKING_ACQUISITION_COOKIE,
  parseBookingAcquisitionCookie,
} from "@/features/booking/lib/booking-acquisition";
import {
  CLIENT_PHONE_FORMAT_MESSAGE,
  createPublicBooking,
  isValidClientPhoneInput,
  isSlotUnavailableDueToBookingConflict,
  normalizeClientEmail,
  normalizeClientPhone,
  PublicBookingError,
  publicBookingErrorCodes,
} from "@/features/booking/lib/booking-public";
import { selectPublicBookingRateLimitNotificationSource } from "@/features/booking/lib/public-booking-rate-limit-notification";
import { type PublicBookingActionState } from "@/features/booking/actions/public-booking-action-state";
import { sendOwnerPublicBookingRateLimitPushover, sendOwnerSystemErrorPushover } from "@/lib/notifications/pushover";
import {
  isPublicBookingOperationKey,
  resolvePublicBookingIdempotency,
} from "@/features/booking/lib/booking-public/idempotency";

const availabilityRefreshMessage =
  "Tento termín byl mezitím obsazen. Nabídku jsme aktualizovali, vyberte prosím jiný čas.";

function readFormString(formData: FormData, key: string) {
  const value = formData.get(key);

  return typeof value === "string" ? value : "";
}

const BOOKING_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS_PER_IP = 8;
const MAX_FAILED_ATTEMPTS_PER_EMAIL = 3;
const BOOKING_IP_RATE_LIMIT_SCOPE = "public-booking-ip";
const BOOKING_EMAIL_RATE_LIMIT_SCOPE = "public-booking-email-failure";
const publicBookingSchema = z.object({
  operationKey: z.string().refine(isPublicBookingOperationKey, "Neplatný identifikátor odeslání."),
  serviceId: z.string().trim().min(1, "Vyberte službu.").max(64, "Vyberte službu z nabídky."),
  slotId: z.string().trim().min(1, "Vyberte termín.").max(64, "Vyberte termín z nabídky."),
  startsAt: z.string().trim().min(1, "Vyberte začátek rezervace."),
  fullName: z
    .string()
    .trim()
    .min(3, "Zadejte celé jméno a příjmení.")
    .max(120, "Jméno je příliš dlouhé.")
    .refine((value) => value.replace(/[^\p{L}]/gu, "").length >= 2, {
      message: "Zadejte platné jméno.",
    }),
  email: z.email("Zadejte platný e-mail.").max(254, "E-mail je příliš dlouhý."),
  phone: z
    .string()
    .trim()
    .max(32, "Telefon je příliš dlouhý.")
    .refine((value) => isValidClientPhoneInput(value), {
      message: CLIENT_PHONE_FORMAT_MESSAGE,
    })
    .optional()
    .or(z.literal("")),
  clientNote: z
    .string()
    .trim()
    .max(600, "Poznámka je příliš dlouhá.")
    .optional()
    .or(z.literal("")),
  voucherCode: z
    .string()
    .trim()
    .max(64, "Kód voucheru je příliš dlouhý.")
    .optional()
    .or(z.literal("")),
});

function isBookingSchemaDriftError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message;

  return (
    message.includes("BookingActionTokenType")
    || message.includes("APPROVE")
    || message.includes("REJECT")
    || message.includes("invalid input value for enum")
  );
}

function getPublicFacingBookingErrorMessage(error: PublicBookingError) {
  if (
    error.suggestedStep === 2
    && (
      error.code === publicBookingErrorCodes.bookingConflict
      || error.code === publicBookingErrorCodes.slotUnavailable
      || error.code === publicBookingErrorCodes.slotNotAllowed
      || error.code === publicBookingErrorCodes.slotTooShort
    )
  ) {
    return availabilityRefreshMessage;
  }

  if (error.code === publicBookingErrorCodes.bookingConflict && error.suggestedStep === 3) {
    return "Údaje se nepodařilo bezpečně ověřit. Zkontrolujte prosím e-mail a telefon, nebo kontaktujte PP Studio ve Zlíně a rezervaci dokončíme společně.";
  }

  return error.message;
}

function extractClientIp(requestHeaders: Headers) {
  return getTrustedClientIp(requestHeaders);
}

function getSubmissionMetadata(requestHeaders: Headers) {
  const clientIp = extractClientIp(requestHeaders);
  const userAgent = requestHeaders.get("user-agent")?.slice(0, 256) ?? undefined;

  return {
    ipAddress: clientIp,
    userAgent,
  };
}

async function writeSubmissionLog(
  requestMetadata: ReturnType<typeof getSubmissionMetadata>,
  data: Prisma.BookingSubmissionLogUncheckedCreateInput & {
    outcome: BookingSubmissionOutcome;
    failureCode?: string;
    failureReason?: string;
    metadata?: Prisma.InputJsonValue;
  },
) {
  try {
    await prisma.bookingSubmissionLog.create({
      data: { ...data, ...requestMetadata },
    });
  } catch (error) {
    await logSafeServerError("Failed to write booking submission audit log", error);
  }
}

export async function createPublicBookingAction(
  _previousState: PublicBookingActionState,
  formData: FormData,
): Promise<PublicBookingActionState> {
  const requestHeaders = await headers();
  const cookieStore = await cookies();
  const acquisitionData = parseBookingAcquisitionCookie(
    cookieStore.get(BOOKING_ACQUISITION_COOKIE)?.value,
  );
  const submissionMetadata = getSubmissionMetadata(requestHeaders);
  const rawEmail = readFormString(formData, "email");
  const parsed = publicBookingSchema.safeParse({
    operationKey: readFormString(formData, "operationKey"),
    serviceId: readFormString(formData, "serviceId"),
    slotId: readFormString(formData, "slotId"),
    startsAt: readFormString(formData, "startsAt"),
    fullName: readFormString(formData, "fullName"),
    email: rawEmail,
    phone: readFormString(formData, "phone"),
    clientNote: readFormString(formData, "clientNote").replace(/\r\n?/g, "\n"),
    voucherCode: readFormString(formData, "voucherCode"),
  });
  const parsedEmail = publicBookingSchema.shape.email.safeParse(rawEmail);
  const emailAddress = parsedEmail.success ? normalizeClientEmail(parsedEmail.data) : undefined;
  const idempotency = parsed.success ? resolvePublicBookingIdempotency(parsed.data.operationKey, {
    serviceId: parsed.data.serviceId,
    slotId: parsed.data.slotId,
    startsAt: Number.isNaN(new Date(parsed.data.startsAt).getTime()) ? parsed.data.startsAt : new Date(parsed.data.startsAt).toISOString(),
    fullName: parsed.data.fullName.trim().replace(/\s+/gu, " "),
    email: normalizeClientEmail(parsed.data.email),
    phone: normalizeClientPhone(parsed.data.phone || undefined) ?? "",
    clientNote: (parsed.data.clientNote ?? "").trim().replace(/\s+/gu, " "),
    voucherCode: parsed.data.voucherCode ?? "",
  }) : null;

  const ipRateLimit = await consumeAtomicRateLimit({ scope: BOOKING_IP_RATE_LIMIT_SCOPE, sourceKey: submissionMetadata.ipAddress, limit: MAX_ATTEMPTS_PER_IP, windowMs: BOOKING_ATTEMPT_WINDOW_MS, requireSourceKey: shouldRequireTrustedClientIp() });
  if (ipRateLimit.failure === "fingerprint-unavailable") {
    await writeSubmissionLog(submissionMetadata, {
      outcome: BookingSubmissionOutcome.BLOCKED,
      failureCode: "RATE_LIMIT_FINGERPRINT_UNAVAILABLE",
      failureReason: "Veřejná rezervace byla odmítnuta, protože chybí důvěryhodná identita klienta pro rate limit.",
    });
    return {
      status: "error",
      formError: "Rezervace teď není dostupná. Zkuste to prosím později.",
      errorCode: "RATE_LIMIT_UNAVAILABLE",
      suggestedStep: 4,
    };
  }

  if (ipRateLimit.allowed && !parsed.success && parsed.error.flatten().fieldErrors.operationKey?.length) {
    await writeSubmissionLog(submissionMetadata, {
      outcome: BookingSubmissionOutcome.FAILED,
      emailAddress,
      failureCode: "INVALID_OPERATION_KEY",
      failureReason: "Rezervační formulář obsahuje neplatný identifikátor odeslání.",
      metadata: { acquisition: acquisitionData },
    });
    return {
      status: "error",
      formError: "Rezervační formulář se nepodařilo bezpečně ověřit. Obnovte stránku a odešlete rezervaci znovu.",
      errorCode: "INVALID_OPERATION_KEY",
      suggestedStep: 4,
    };
  }

  // Replays still consume the IP budget, but do not spend a booking attempt
  // against the email budget or get rejected by a previous email failure.
  if (ipRateLimit.allowed && parsed.success && idempotency) {
    try {
      const existing = await prisma.publicBookingOperation.findUnique({
        where: { operationKeyHash: idempotency.operationKeyHash },
        select: { fingerprint: true },
      });
      if (existing) {
        const sameContent = existing.fingerprint === idempotency.requestFingerprint;
        return sameContent
          ? { status: "replayed", formError: "Požadavek už byl přijat. Zkontrolujte potvrzovací e-mail; odkazy z bezpečnostních důvodů znovu nezobrazujeme.", errorCode: publicBookingErrorCodes.idempotencyReplay }
          : { status: "error", formError: "Tento pokus už byl použit s jiným obsahem. Ověřte prosím e-mail nebo kontaktujte studio, než odešlete nový požadavek.", errorCode: publicBookingErrorCodes.idempotencyConflict, suggestedStep: 4 };
      }
    } catch (error) {
      await logSafeServerError("Public booking idempotency lookup failed", error);
    }
  }

  const emailRateLimit = ipRateLimit.allowed && emailAddress
    ? await consumeAtomicRateLimit({ scope: BOOKING_EMAIL_RATE_LIMIT_SCOPE, sourceKey: emailAddress, limit: MAX_FAILED_ATTEMPTS_PER_EMAIL, windowMs: BOOKING_ATTEMPT_WINDOW_MS })
    : { allowed: true, attempts: 0 };
  const ipAttempts = ipRateLimit.attempts;
  const emailFailures = emailRateLimit.attempts;

  if (!ipRateLimit.allowed || (emailAddress !== undefined && !emailRateLimit.allowed)) {
    await writeSubmissionLog(submissionMetadata, {
      outcome: BookingSubmissionOutcome.BLOCKED,
      emailAddress,
      failureCode: "RATE_LIMITED",
      failureReason: "Příliš mnoho pokusů v krátkém čase.",
      metadata: {
        ipAttempts,
        emailFailures,
        acquisition: acquisitionData,
      },
    });

    const rateLimitSource = selectPublicBookingRateLimitNotificationSource({
      ipRateLimitAllowed: ipRateLimit.allowed,
      ipAddress: submissionMetadata.ipAddress,
      emailAddress,
    });

    if (rateLimitSource.sourceKey) {
      await sendOwnerPublicBookingRateLimitPushover({
        sourceKey: rateLimitSource.sourceKey,
        sourceKind: rateLimitSource.sourceKind,
        ipAttempts,
        emailFailures,
      });
    }

    await releaseAtomicRateLimitReservation(emailRateLimit.reservationId);

    return {
      status: "error",
      formError: "Odeslali jste příliš mnoho pokusů. Počkejte prosím chvíli a zkuste to znovu.",
      errorCode: "RATE_LIMITED",
      suggestedStep: 4,
    };
  }

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    await writeSubmissionLog(submissionMetadata, {
      outcome: BookingSubmissionOutcome.FAILED,
      emailAddress,
      failureCode: "VALIDATION_ERROR",
      failureReason: "Formulář potřebuje doplnit nebo opravit.",
      metadata: {
        fieldErrors: {
          serviceId: fieldErrors.serviceId?.[0],
          slotId: fieldErrors.slotId?.[0],
          startsAt: fieldErrors.startsAt?.[0],
          fullName: fieldErrors.fullName?.[0],
          email: fieldErrors.email?.[0],
          phone: fieldErrors.phone?.[0],
          clientNote: fieldErrors.clientNote?.[0],
          voucherCode: fieldErrors.voucherCode?.[0],
        },
        acquisition: acquisitionData,
      },
    });

    return {
      status: "error",
      formError: "Formulář potřebuje doplnit nebo opravit.",
      errorCode: "VALIDATION_ERROR",
      suggestedStep:
        fieldErrors.serviceId || fieldErrors.slotId || fieldErrors.startsAt
          ? 2
          : fieldErrors.fullName || fieldErrors.email || fieldErrors.phone || fieldErrors.clientNote
            ? 3
            : fieldErrors.voucherCode
              ? 3
            : 4,
      fieldErrors: {
        serviceId: fieldErrors.serviceId?.[0],
        slotId: fieldErrors.slotId?.[0],
        startsAt: fieldErrors.startsAt?.[0],
        fullName: fieldErrors.fullName?.[0],
        email: fieldErrors.email?.[0],
        phone: fieldErrors.phone?.[0],
        clientNote: fieldErrors.clientNote?.[0],
        voucherCode: fieldErrors.voucherCode?.[0],
      },
    };
  }

  async function releaseAcceptedBookingLimit() {
    try {
      await releaseAtomicRateLimitReservation(emailRateLimit.reservationId);
    } catch (error) {
      await logSafeServerError("Failed to release public booking email rate limit reservation after booking creation", error);
    }
  }

  try {
    if (!idempotency) throw new Error("Invalid public booking operation key");
    const result = await createPublicBooking({
      ...idempotency,
      serviceId: parsed.data.serviceId,
      slotId: parsed.data.slotId,
      startsAt: parsed.data.startsAt,
      fullName: parsed.data.fullName,
      email: normalizeClientEmail(parsed.data.email),
      phone: normalizeClientPhone(parsed.data.phone || undefined),
      clientNote: parsed.data.clientNote || undefined,
      voucherCode: parsed.data.voucherCode || undefined,
      acquisition: acquisitionData,
    });

    await writeSubmissionLog(submissionMetadata, {
      outcome: BookingSubmissionOutcome.SUCCESS,
      emailAddress,
      bookingId: result.bookingId,
      serviceId: parsed.data.serviceId,
      slotId: parsed.data.slotId,
      metadata: {
        startsAt: parsed.data.startsAt,
        acquisition: acquisitionData,
      },
    });

    await releaseAcceptedBookingLimit();

    return {
      status: "success",
      confirmation: result,
    };
  } catch (error) {
    if (error instanceof PublicBookingError) {
      if (error.code === publicBookingErrorCodes.idempotencyReplay) {
        await releaseAcceptedBookingLimit();
        return { status: "replayed", formError: error.message, errorCode: error.code };
      }
      // A concurrent submit can commit after the initial operation lookup.
      if (error.code === publicBookingErrorCodes.idempotencyConflict) {
        await releaseAcceptedBookingLimit();
      }
      const publicFormError = getPublicFacingBookingErrorMessage(error);

      await writeSubmissionLog(submissionMetadata, {
        outcome: BookingSubmissionOutcome.FAILED,
        emailAddress,
        serviceId: parsed.success ? parsed.data.serviceId : undefined,
        slotId: parsed.success ? parsed.data.slotId : undefined,
        failureCode: error.code,
        failureReason: error.message,
        metadata: {
          suggestedStep: error.suggestedStep,
          field: error.code === publicBookingErrorCodes.voucherInvalid ? "voucherCode" : undefined,
          acquisition: acquisitionData,
        },
      });

      if (error.code === publicBookingErrorCodes.bookingConflict) {
        await releaseAtomicRateLimitReservation(emailRateLimit.reservationId);
      }

      if (
        error.code === publicBookingErrorCodes.bookingConflict
        || isSlotUnavailableDueToBookingConflict(error)
      ) {
        await sendOwnerSystemErrorPushover({
          title: "PP Studio - konflikt verejne rezervace",
          message: `Verejna rezervace vratila kod ${error.code}.`,
          context: {
            contextId: parsed.success ? parsed.data.slotId : "public-booking-conflict",
            slotId: parsed.success ? parsed.data.slotId : null,
            serviceId: parsed.success ? parsed.data.serviceId : null,
          },
          error,
        });
      }

      return {
        status: "error",
        formError: publicFormError,
        errorCode: error.code,
        suggestedStep: error.suggestedStep,
        availabilityErrorId:
          error.suggestedStep === 2
          && (
            error.code === publicBookingErrorCodes.bookingConflict
            || error.code === publicBookingErrorCodes.slotUnavailable
            || error.code === publicBookingErrorCodes.slotNotAllowed
            || error.code === publicBookingErrorCodes.slotTooShort
          )
            ? randomUUID()
            : undefined,
        fieldErrors:
          error.code === publicBookingErrorCodes.voucherInvalid && publicFormError
            ? { voucherCode: publicFormError }
            : undefined,
      };
    }

    if (isBookingSchemaDriftError(error)) {
      await logSafeServerError("Public booking action failed due to schema drift", error);

      await sendOwnerSystemErrorPushover({
        title: "PP Studio - systemova chyba",
        message: "Verejne vytvoreni rezervace narazilo na schema drift nebo chybejici migraci.",
        context: {
          contextId: "public-booking-schema-drift",
          slotId: parsed.success ? parsed.data.slotId : null,
        },
        error,
      });

      await writeSubmissionLog(submissionMetadata, {
        outcome: BookingSubmissionOutcome.FAILED,
        emailAddress,
        serviceId: parsed.success ? parsed.data.serviceId : undefined,
        slotId: parsed.success ? parsed.data.slotId : undefined,
        failureCode: "SCHEMA_MISMATCH",
        failureReason: "Databáze nemá aplikované migrace pro nové booking action tokeny.",
        metadata: {
          acquisition: acquisitionData,
        },
      });

      return {
        status: "error",
        formError:
          "Rezervaci se teď nepodařilo dokončit. Zkuste to prosím znovu později nebo kontaktujte studio.",
        errorCode: "UNEXPECTED_ERROR",
        suggestedStep: 4,
      };
    }

    await logSafeServerError("Public booking action failed", error);

    await sendOwnerSystemErrorPushover({
      title: "PP Studio - systemova chyba",
      message: "Verejne vytvoreni rezervace skoncilo neocekavanou chybou.",
      context: {
        contextId: parsed.data.slotId,
      },
      error,
    });

    await writeSubmissionLog(submissionMetadata, {
      outcome: BookingSubmissionOutcome.FAILED,
      emailAddress,
      serviceId: parsed.success ? parsed.data.serviceId : undefined,
      slotId: parsed.success ? parsed.data.slotId : undefined,
      failureCode: "UNEXPECTED_ERROR",
      failureReason: "Rezervaci se teď nepodařilo potvrdit. Zkuste to prosím znovu za chvíli.",
      metadata: {
        acquisition: acquisitionData,
      },
    });

    return {
      status: "error",
      formError: "Rezervaci se teď nepodařilo potvrdit. Zkuste to prosím znovu za chvíli.",
      errorCode: "UNEXPECTED_ERROR",
      suggestedStep: 4,
    };
  }
}
