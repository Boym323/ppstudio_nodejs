import { logSafeServerError } from "@/lib/logging/server-error";
import { NextResponse } from "next/server";

import { VoucherTemplateError } from "@/features/vouchers/lib/voucher-template-error";

type VoucherPdfErrorContext = {
  templateKey?: string | null;
  voucherId?: string;
  batchId?: string;
};

function isMissingAssetError(error: unknown) {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }

  return (error as { code?: unknown }).code === "ENOENT";
}

function safePdfErrorResponse(message: string, status: number) {
  return new NextResponse(message, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function handleVoucherPdfError(error: unknown, context: VoucherPdfErrorContext) {
  if (error instanceof VoucherTemplateError) {
    await logSafeServerError("Voucher PDF template configuration failed", error, {
      ...context,
      templateKey: error.templateKey ?? context.templateKey,
    });

    return safePdfErrorResponse("Vzhled voucheru není dostupný. PDF voucheru nyní nelze vygenerovat.", 409);
  }

  if (isMissingAssetError(error)) {
    await logSafeServerError("Voucher PDF master asset is missing", error, context);

    return safePdfErrorResponse("PDF voucheru nyní nelze vygenerovat.", 503);
  }

  await logSafeServerError("Voucher PDF render failed", error, context);

  return safePdfErrorResponse("PDF voucheru nyní nelze vygenerovat.", 500);
}
