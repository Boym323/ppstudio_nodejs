import { Prisma, VoucherStatus, VoucherType } from "@/generated/prisma/client";
import { createHash } from "node:crypto";

import { allocateVoucherCode } from "@/features/vouchers/lib/voucher-code";
import { redeemVoucherForBooking } from "@/features/vouchers/lib/voucher-redemption";
import { validateVoucherForBookingInput } from "@/features/vouchers/lib/voucher-validation";
import { STRICT_VOUCHER_RENDER_POLICY } from "@/features/vouchers/lib/voucher-render-policy";
import { CURRENT_VOUCHER_TEMPLATE_VALIDATION_POLICY } from "@/features/vouchers/lib/voucher-template-validation-policy";
import {
  createVoucherSchema,
  redeemVoucherSchema,
  validateVoucherCodeSchema,
  type CreateVoucherInput,
  type RedeemVoucherInput,
  type ValidateVoucherCodeInput,
} from "@/features/vouchers/schemas/voucher-schemas";
import {
  isTransientTransactionConflict,
  runSerializableTransaction,
  waitForTransientRetry,
} from "@/lib/serializable-transaction";
import { prisma } from "@/lib/prisma";

const MAX_CREATE_TRANSACTION_ATTEMPTS = 8;

export const voucherManagementErrorCodes = {
  templateUnavailable: "TEMPLATE_UNAVAILABLE",
  serviceNotFound: "SERVICE_NOT_FOUND",
  serviceNotActive: "SERVICE_NOT_ACTIVE",
  servicePriceMissing: "SERVICE_PRICE_MISSING",
  transientConflict: "TRANSIENT_CONFLICT",
  operationFailed: "OPERATION_FAILED",
  idempotencyConflict: "IDEMPOTENCY_CONFLICT",
} as const;

export class VoucherManagementError extends Error {
  constructor(
    readonly code: (typeof voucherManagementErrorCodes)[keyof typeof voucherManagementErrorCodes],
    message: string,
  ) {
    super(message);
    this.name = "VoucherManagementError";
  }
}

function nullableText(value: string | undefined) {
  return value?.trim() ? value.trim() : null;
}

function voucherCreateFingerprint(parsed: ReturnType<typeof createVoucherSchema.parse>, actorUserId: string | null) {
  return createHash("sha256").update(JSON.stringify([
    actorUserId,
    parsed.type,
    parsed.templateKey,
    parsed.type === VoucherType.VALUE ? parsed.originalValueCzk : parsed.serviceId,
    parsed.validFrom?.toISOString() ?? null,
    parsed.validUntil?.toISOString() ?? null,
    nullableText(parsed.purchaserName),
    nullableText(parsed.purchaserEmail),
    nullableText(parsed.recipientName),
    nullableText(parsed.message),
    nullableText(parsed.internalNote),
  ])).digest("hex");
}

function isUniqueCodeCollision(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002" &&
    Array.isArray(error.meta?.target) &&
    error.meta.target.includes("code")
  );
}

function isInteractiveTransactionTimeout(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2028";
}

export async function createVoucher(input: CreateVoucherInput, createdByUserId: string | null, idempotencyKey?: string) {
  const parsed = createVoucherSchema.parse(input);
  const requestFingerprint = idempotencyKey ? voucherCreateFingerprint(parsed, createdByUserId) : null;

  const now = new Date();

  for (let attempt = 0; attempt < MAX_CREATE_TRANSACTION_ATTEMPTS; attempt += 1) {
    try {
      return await runSerializableTransaction(async (tx) => {
        if (idempotencyKey) {
          const existing = await tx.voucher.findUnique({ where: { createRequestKey: idempotencyKey } });
          if (existing) {
            if (existing.createRequestFingerprint !== requestFingerprint) {
              throw new VoucherManagementError(voucherManagementErrorCodes.idempotencyConflict, "Voucher request key was reused with different parameters.");
            }
            return existing;
          }
        }
        const template = await tx.voucherTemplate.findUnique({ where: { key: parsed.templateKey } });
        if (!template || template.status !== "PUBLISHED" || !template.allowedTypes.includes(parsed.type) || template.validationPolicy !== CURRENT_VOUCHER_TEMPLATE_VALIDATION_POLICY) {
          throw new VoucherManagementError(
            voucherManagementErrorCodes.templateUnavailable,
            "Vybraný vzhled voucheru už není dostupný.",
          );
        }

        const code = await allocateVoucherCode(tx, now, { failFast: true });

        if (parsed.type === VoucherType.VALUE) {
          return tx.voucher.create({
            data: {
              code,
              createRequestKey: idempotencyKey,
              createRequestFingerprint: requestFingerprint,
              type: VoucherType.VALUE,
              templateKey: parsed.templateKey,
              templateId: template.id,
              status: VoucherStatus.ACTIVE,
              purchaserName: nullableText(parsed.purchaserName),
              purchaserEmail: nullableText(parsed.purchaserEmail),
              recipientName: nullableText(parsed.recipientName),
              message: nullableText(parsed.message),
              originalValueCzk: parsed.originalValueCzk,
              remainingValueCzk: parsed.originalValueCzk,
              serviceId: null,
              serviceNameSnapshot: null,
              servicePriceSnapshotCzk: null,
              serviceDurationSnapshot: null,
              validFrom: parsed.validFrom ?? now,
              validUntil: parsed.validUntil ?? null,
              issuedAt: now,
              renderPolicy: STRICT_VOUCHER_RENDER_POLICY,
              internalNote: nullableText(parsed.internalNote),
              createdByUserId,
            },
          });
        }

        const service = await tx.service.findUnique({
          where: { id: parsed.serviceId },
          select: {
            id: true,
            name: true,
            publicName: true,
            priceFromCzk: true,
            durationMinutes: true,
            isActive: true,
          },
        });

        if (!service) {
          throw new VoucherManagementError(
            voucherManagementErrorCodes.serviceNotFound,
            "Vybraná služba neexistuje.",
          );
        }

        if (!service.isActive) {
          throw new VoucherManagementError(
            voucherManagementErrorCodes.serviceNotActive,
            "Vybraná služba už není aktivní.",
          );
        }

        if (service.priceFromCzk === null) {
          throw new VoucherManagementError(
            voucherManagementErrorCodes.servicePriceMissing,
            "Vybraná služba nemá nastavenou cenu a nelze ji použít pro voucher.",
          );
        }

        return tx.voucher.create({
          data: {
            code,
            createRequestKey: idempotencyKey,
            createRequestFingerprint: requestFingerprint,
            type: VoucherType.SERVICE,
            templateKey: parsed.templateKey,
            templateId: template.id,
            status: VoucherStatus.ACTIVE,
            purchaserName: nullableText(parsed.purchaserName),
            purchaserEmail: nullableText(parsed.purchaserEmail),
            recipientName: nullableText(parsed.recipientName),
            message: nullableText(parsed.message),
            originalValueCzk: service.priceFromCzk,
            remainingValueCzk: null,
            serviceId: service.id,
            serviceNameSnapshot: service.publicName ?? service.name,
            servicePriceSnapshotCzk: service.priceFromCzk,
            serviceDurationSnapshot: service.durationMinutes,
            validFrom: parsed.validFrom ?? now,
            validUntil: parsed.validUntil ?? null,
            issuedAt: now,
            renderPolicy: STRICT_VOUCHER_RENDER_POLICY,
            internalNote: nullableText(parsed.internalNote),
            createdByUserId,
          },
        });
      }, { maxRetries: 0 });
    } catch (error) {
      if (idempotencyKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await prisma.voucher.findUnique({ where: { createRequestKey: idempotencyKey } });
        if (existing) {
          if (existing.createRequestFingerprint === requestFingerprint) return existing;
          throw new VoucherManagementError(voucherManagementErrorCodes.idempotencyConflict, "Voucher request key was reused with different parameters.");
        }
      }
      if (isInteractiveTransactionTimeout(error)) {
        console.warn("Voucher creation transaction timed out", {
          operation: "createVoucher",
          attempt: attempt + 1,
          prismaCode: "P2028",
        });
        throw new VoucherManagementError(
          voucherManagementErrorCodes.operationFailed,
          "Operaci se nepodařilo dokončit. Zkuste ji prosím znovu.",
        );
      }

      if (!isTransientTransactionConflict(error) && !isUniqueCodeCollision(error)) {
        throw error;
      }

      if (attempt + 1 < MAX_CREATE_TRANSACTION_ATTEMPTS) {
        await waitForTransientRetry(attempt + 1);
        continue;
      }

      throw new VoucherManagementError(
        voucherManagementErrorCodes.transientConflict,
        "Operaci se kvůli souběžné změně nepodařilo dokončit. Zkuste ji prosím znovu.",
      );
    }
  }

  throw new VoucherManagementError(
    voucherManagementErrorCodes.transientConflict,
    "Operaci se kvůli souběžné změně nepodařilo dokončit. Zkuste ji prosím znovu.",
  );
}

export async function validateVoucherCode(input: ValidateVoucherCodeInput) {
  const parsed = validateVoucherCodeSchema.parse(input);

  return validateVoucherForBookingInput(parsed);
}

export async function redeemVoucher(input: RedeemVoucherInput) {
  const parsed = redeemVoucherSchema.parse(input);

  return redeemVoucherForBooking(parsed);
}
