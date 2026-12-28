import { VoucherStatus, VoucherStockItemStatus, VoucherType } from "@/generated/prisma/browser";

import { normalizeVoucherCode } from "@/features/vouchers/lib/voucher-code";
import {
  formatVoucherType,
  getEffectiveVoucherStatus,
} from "@/features/vouchers/lib/voucher-format";
import { prisma } from "@/lib/prisma";

export const voucherValidationReasonCodes = {
  invalidInput: "INVALID_INPUT",
  notFound: "NOT_FOUND",
  draft: "DRAFT",
  cancelled: "CANCELLED",
  redeemed: "REDEEMED",
  expired: "EXPIRED",
  noRemainingValue: "NO_REMAINING_VALUE",
  serviceMismatch: "SERVICE_MISMATCH",
  notActivated: "NOT_ACTIVATED",
  stockVoid: "STOCK_VOID",
} as const;

export type VoucherValidationReasonCode =
  (typeof voucherValidationReasonCodes)[keyof typeof voucherValidationReasonCodes];

// Pouze pro serverový audit. Veřejné výsledky zachovávají původní strukturu.
export type VoucherVerificationAudit = {
  voucherId?: string;
  voucherStatus?: VoucherStatus;
  stockItemId?: string;
  stockItemStatus?: VoucherStockItemStatus;
};

export type ValidateVoucherForBookingResult =
  | {
      ok: true;
      voucherId: string;
      code: string;
      type: VoucherType;
      status: VoucherStatus;
      displayLabel: string;
      remainingValueCzk?: number;
      serviceNameSnapshot?: string;
    }
  | {
      ok: false;
      reason: VoucherValidationReasonCode;
      serviceNameSnapshot?: string;
    };

export type PublicVoucherVerificationResult =
  | {
      ok: true;
      code: string;
      type: VoucherType;
      remainingValueCzk: number | null;
      serviceNameSnapshot: string | null;
      serviceSlug: string | null;
      validUntil: Date | null;
    }
  | {
      ok: false;
      reason: VoucherValidationReasonCode;
    };

function getBlockedReason(status: VoucherStatus): VoucherValidationReasonCode | null {
  switch (status) {
    case VoucherStatus.DRAFT:
      return voucherValidationReasonCodes.draft;
    case VoucherStatus.CANCELLED:
      return voucherValidationReasonCodes.cancelled;
    case VoucherStatus.REDEEMED:
      return voucherValidationReasonCodes.redeemed;
    case VoucherStatus.EXPIRED:
      return voucherValidationReasonCodes.expired;
    case VoucherStatus.ACTIVE:
    case VoucherStatus.PARTIALLY_REDEEMED:
      return null;
  }
}

async function findStockItemForVerification(code: string, audit?: VoucherVerificationAudit) {
  const stockItem = await prisma.voucherStockItem.findUnique({
    where: { code },
    select: { id: true, status: true, voucherId: true },
  });
  if (audit && stockItem) {
    audit.stockItemId = stockItem.id;
    audit.stockItemStatus = stockItem.status;
  }
  return stockItem;
}

export async function verifyVoucherPublic(input: {
  code: string;
  now?: Date;
}, audit?: VoucherVerificationAudit): Promise<PublicVoucherVerificationResult> {
  const code = normalizeVoucherCode(input.code);
  const now = input.now ?? new Date();

  if (!code) {
    return { ok: false, reason: voucherValidationReasonCodes.invalidInput };
  }

  const voucher = await prisma.voucher.findUnique({
    where: { code },
    select: {
      id: true,
      code: true,
      type: true,
      status: true,
      remainingValueCzk: true,
      serviceNameSnapshot: true,
      service: {
        select: {
          slug: true,
        },
      },
      validFrom: true,
      validUntil: true,
    },
  });

  if (!voucher) {
    const stockItem = await findStockItemForVerification(code, audit);

    if (stockItem) {
      if (stockItem.status === "VOID") {
        return { ok: false, reason: voucherValidationReasonCodes.stockVoid };
      }

      if (stockItem.status === "ACTIVATED") {
        console.error("Voucher stock integrity problem: activated item has no Voucher.", {
          stockItemId: stockItem.id,
          voucherId: stockItem.voucherId,
        });
        return { ok: false, reason: voucherValidationReasonCodes.notFound };
      }

      return { ok: false, reason: voucherValidationReasonCodes.notActivated };
    }

    return { ok: false, reason: voucherValidationReasonCodes.notFound };
  }

  const effectiveStatus = getEffectiveVoucherStatus(voucher, now);
  if (audit) {
    audit.voucherId = voucher.id;
    audit.voucherStatus = effectiveStatus;
  }
  const blockedReason = getBlockedReason(effectiveStatus);

  if (blockedReason) {
    return { ok: false, reason: blockedReason };
  }

  if (voucher.type === VoucherType.VALUE && (voucher.remainingValueCzk ?? 0) <= 0) {
    return { ok: false, reason: voucherValidationReasonCodes.noRemainingValue };
  }

  return {
    ok: true,
    code: voucher.code,
    type: voucher.type,
    remainingValueCzk: voucher.type === VoucherType.VALUE ? (voucher.remainingValueCzk ?? 0) : null,
    serviceNameSnapshot: voucher.type === VoucherType.SERVICE ? voucher.serviceNameSnapshot : null,
    serviceSlug: voucher.type === VoucherType.SERVICE ? voucher.service?.slug ?? null : null,
    validUntil: voucher.validUntil,
  };
}

export async function validateVoucherForBookingInput(input: {
  code: string;
  serviceId: string;
  now?: Date;
}, audit?: VoucherVerificationAudit): Promise<ValidateVoucherForBookingResult> {
  const code = normalizeVoucherCode(input.code);
  const serviceId = input.serviceId.trim();
  const now = input.now ?? new Date();

  if (!code || !serviceId) {
    return { ok: false, reason: voucherValidationReasonCodes.invalidInput };
  }

  const voucher = await prisma.voucher.findUnique({
    where: { code },
    select: {
      id: true,
      code: true,
      type: true,
      status: true,
      remainingValueCzk: true,
      serviceId: true,
      serviceNameSnapshot: true,
      validFrom: true,
      validUntil: true,
    },
  });

  if (!voucher) {
    // Skladový kus nemění výsledek rezervace ani při výpadku doplňkového čtení.
    if (audit) {
      await findStockItemForVerification(code, audit).catch(() => {
        console.error("Failed to read voucher stock for verification audit");
      });
    }
    return { ok: false, reason: voucherValidationReasonCodes.notFound };
  }

  const effectiveStatus = getEffectiveVoucherStatus(voucher, now);
  if (audit) {
    audit.voucherId = voucher.id;
    audit.voucherStatus = effectiveStatus;
  }
  const blockedReason = getBlockedReason(effectiveStatus);

  if (blockedReason) {
    return { ok: false, reason: blockedReason };
  }

  if (voucher.type === VoucherType.VALUE) {
    if ((voucher.remainingValueCzk ?? 0) <= 0) {
      return { ok: false, reason: voucherValidationReasonCodes.noRemainingValue };
    }

    return {
      ok: true,
      voucherId: voucher.id,
      code: voucher.code,
      type: voucher.type,
      status: effectiveStatus,
      displayLabel: `${formatVoucherType(voucher.type)} - ${voucher.remainingValueCzk} Kč`,
      remainingValueCzk: voucher.remainingValueCzk ?? 0,
    };
  }

  if (voucher.serviceId !== serviceId) {
    return {
      ok: false,
      reason: voucherValidationReasonCodes.serviceMismatch,
      serviceNameSnapshot: voucher.serviceNameSnapshot ?? undefined,
    };
  }

  return {
    ok: true,
    voucherId: voucher.id,
    code: voucher.code,
    type: voucher.type,
    status: effectiveStatus,
    displayLabel: voucher.serviceNameSnapshot
      ? `${formatVoucherType(voucher.type)} - ${voucher.serviceNameSnapshot}`
      : formatVoucherType(voucher.type),
    serviceNameSnapshot: voucher.serviceNameSnapshot ?? undefined,
  };
}
