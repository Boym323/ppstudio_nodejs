"use server";

import { AdminRole, VoucherType } from "@/generated/prisma/browser";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { type AdminArea } from "@/config/navigation";
import { type CancelVoucherActionState } from "@/features/admin/actions/cancel-voucher-action-state";
import { type CreateVoucherActionState } from "@/features/admin/actions/create-voucher-action-state";
import { type UpdateVoucherOperationalDetailsActionState } from "@/features/admin/actions/update-voucher-operational-details-action-state";
import {
  getAdminVoucherHref,
  getAdminVouchersHref,
} from "@/features/admin/lib/admin-vouchers";
import {
  createVoucher,
  VoucherManagementError,
  voucherManagementErrorCodes,
} from "@/features/vouchers/lib/voucher-management";
import {
  cancelVoucherOperationally,
  updateVoucherOperationalDetails,
  VoucherOperationError,
  voucherOperationErrorCodes,
} from "@/features/vouchers/lib/voucher-operations";
import { optionalVoucherValidityDate } from "@/features/vouchers/lib/voucher-validity-date";
import { createVoucherSchema } from "@/features/vouchers/schemas/voucher-schemas";
import { getVoucherTemplateByKey, isVoucherTemplateAllowedForType, isVoucherTemplateCurrentForIssuance } from "@/features/vouchers/lib/voucher-template-repository";
import { requireRole } from "@/lib/auth/session";
import { sendOwnerSystemErrorPushover } from "@/lib/notifications/pushover";
import { prisma } from "@/lib/prisma";

function readFormString(formData: FormData, key: string) {
  const value = formData.get(key);

  return typeof value === "string" ? value : "";
}

function readArea(value: string): AdminArea {
  return value === "salon" ? "salon" : "owner";
}

function resolveActionArea(role: AdminRole, requestedArea: AdminArea): AdminArea {
  if (role === AdminRole.SALON) {
    return "salon";
  }

  return requestedArea;
}

const optionalText = (maxLength: number, message: string) =>
  z
    .string()
    .trim()
    .max(maxLength, message)
    .optional()
    .or(z.literal(""))
    .transform((value) => value || undefined);

const updateVoucherOperationalDetailsSchema = z.object({
  area: z.enum(["owner", "salon"]),
  voucherId: z.string().trim().min(1, "Voucher je potřeba vybrat.").max(64),
  expectedUpdatedAt: z.iso.datetime(),
  purchaserName: optionalText(160, "Jméno kupujícího je příliš dlouhé."),
  purchaserEmail: optionalText(240, "E-mail kupujícího je příliš dlouhý.").pipe(
    z.email("E-mail kupujícího není platný.").optional(),
  ),
  validUntil: optionalVoucherValidityDate("end"),
  internalNote: optionalText(2000, "Interní poznámka je příliš dlouhá."),
});
const voucherCreateRequestKeySchema = z.string().uuid("Neplatný identifikátor vytvoření voucheru.");

const cancelVoucherSchema = z.object({
  area: z.enum(["owner", "salon"]),
  voucherId: z.string().trim().min(1, "Voucher je potřeba vybrat.").max(64),
  cancelReason: z
    .string()
    .trim()
    .min(3, "Důvod zrušení musí mít alespoň 3 znaky.")
    .max(500, "Důvod zrušení může mít maximálně 500 znaků."),
});

function revalidateVoucherPaths(area: AdminArea, voucherId: string) {
  revalidatePath(getAdminVoucherHref(area, voucherId));
  revalidatePath(getAdminVouchersHref(area));
  revalidatePath("/admin/vouchery");
  revalidatePath("/admin/provoz/vouchery");
  revalidatePath("/vouchery/overeni");
}

function getVoucherManagementFormError(error: unknown) {
  if (!(error instanceof VoucherManagementError)) {
    return null;
  }

  switch (error.code) {
    case voucherManagementErrorCodes.serviceNotFound:
      return "Vybranou službu se nepodařilo najít.";
    case voucherManagementErrorCodes.serviceNotActive:
      return "Vybraná služba už není aktivní.";
    case voucherManagementErrorCodes.servicePriceMissing:
      return "Vybraná služba nemá nastavenou cenu a nelze ji použít pro voucher.";
    case voucherManagementErrorCodes.templateUnavailable:
      return "Vybraný vzhled voucheru už není dostupný.";
    case voucherManagementErrorCodes.transientConflict:
      return "Voucher se kvůli souběžné změně nepodařilo vytvořit. Zkuste to prosím znovu.";
    case voucherManagementErrorCodes.operationFailed:
      return "Voucher se teď nepodařilo vytvořit. Zkuste to prosím znovu.";
    case voucherManagementErrorCodes.idempotencyConflict:
      return "Tento požadavek na voucher už byl použit s jinými parametry. Obnovte formulář a zkuste to znovu.";
  }
}

export async function createAdminVoucherAction(
  _previousState: CreateVoucherActionState,
  formData: FormData,
): Promise<CreateVoucherActionState> {
  const session = await requireRole([AdminRole.OWNER, AdminRole.SALON]);
  const area = resolveActionArea(session.role, readArea(readFormString(formData, "area")));
  const type = readFormString(formData, "type");
  const parsed = createVoucherSchema.safeParse({
    type,
    templateKey: readFormString(formData, "templateKey") || undefined,
    originalValueCzk: type === VoucherType.VALUE ? readFormString(formData, "originalValueCzk") : undefined,
    serviceId: type === VoucherType.SERVICE ? readFormString(formData, "serviceId") : undefined,
    validFrom: readFormString(formData, "validFrom"),
    validUntil: readFormString(formData, "validUntil"),
    purchaserName: readFormString(formData, "purchaserName"),
    purchaserEmail: readFormString(formData, "purchaserEmail"),
    recipientName: readFormString(formData, "recipientName"),
    message: readFormString(formData, "message"),
    internalNote: readFormString(formData, "internalNote"),
    createRequestKey: readFormString(formData, "createRequestKey"),
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    return {
      status: "error",
      formError: "Voucher je potřeba ještě doplnit nebo opravit.",
      fieldErrors: {
        type: fieldErrors.type?.[0],
        templateKey: fieldErrors.templateKey?.[0],
        originalValueCzk: fieldErrors.originalValueCzk?.[0],
        serviceId: fieldErrors.serviceId?.[0],
        validFrom: fieldErrors.validFrom?.[0],
        validUntil: fieldErrors.validUntil?.[0],
        purchaserName: fieldErrors.purchaserName?.[0],
        purchaserEmail: fieldErrors.purchaserEmail?.[0],
        recipientName: fieldErrors.recipientName?.[0],
        message: fieldErrors.message?.[0],
        internalNote: fieldErrors.internalNote?.[0],
      },
    };
  }
  const requestKey = voucherCreateRequestKeySchema.safeParse(readFormString(formData, "createRequestKey"));
  if (!requestKey.success) return { status: "error", formError: "Formulář se nepodařilo bezpečně odeslat. Obnovte stránku a zkuste to znovu." };

  const template = await getVoucherTemplateByKey(parsed.data.templateKey);
  if (!template || template.status !== "PUBLISHED" || !isVoucherTemplateAllowedForType(template, parsed.data.type) || !isVoucherTemplateCurrentForIssuance(template)) {
    return {
      status: "error",
      formError: "Vybraný vzhled voucheru už není dostupný.",
      fieldErrors: {
        templateKey: "Vyberte vzhled dostupný pro tento typ voucheru.",
      },
    };
  }

  if (parsed.data.type === VoucherType.SERVICE) {
    const service = await prisma.service.findFirst({
      where: {
        id: parsed.data.serviceId,
        isActive: true,
      },
      select: {
        id: true,
      },
    });

    if (!service) {
      return {
        status: "error",
        formError: "Vybraná služba už není aktivní.",
        fieldErrors: {
          serviceId: "Vyberte aktivní službu.",
        },
      };
    }
  }

  const actorUserId = session.sub;
  let voucherId = "";

  try {
    const voucher = await createVoucher(parsed.data, actorUserId, requestKey.data);
    voucherId = voucher.id;
  } catch (error) {
    const formError = getVoucherManagementFormError(error);
    if (formError) {
      return {
        status: "error",
        formError,
        fieldErrors: parsed.data.type === VoucherType.SERVICE ? { serviceId: formError } : undefined,
      };
    }

    await sendOwnerSystemErrorPushover({
      title: "PP Studio - systemova chyba",
      message: "Vytvoreni voucheru selhalo neocekavanou chybou.",
      context: {
        contextId: `${area}:${parsed.data.type}:${parsed.data.validFrom}`,
      },
      error,
    });

    return {
      status: "error",
      formError: "Voucher se teď nepodařilo vytvořit. Zkuste to prosím znovu.",
    };
  }

  revalidatePath(getAdminVouchersHref(area));
  redirect(getAdminVoucherHref(area, voucherId));
}

export async function updateVoucherOperationalDetailsAction(
  _previousState: UpdateVoucherOperationalDetailsActionState,
  formData: FormData,
): Promise<UpdateVoucherOperationalDetailsActionState> {
  const session = await requireRole([AdminRole.OWNER, AdminRole.SALON]);
  const parsed = updateVoucherOperationalDetailsSchema.safeParse({
    area: readArea(readFormString(formData, "area")),
    voucherId: readFormString(formData, "voucherId"),
    expectedUpdatedAt: readFormString(formData, "expectedUpdatedAt"),
    purchaserName: readFormString(formData, "purchaserName"),
    purchaserEmail: readFormString(formData, "purchaserEmail"),
    validUntil: readFormString(formData, "validUntil"),
    internalNote: readFormString(formData, "internalNote"),
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    return {
      status: "error",
      formError: "Provozní údaje je potřeba ještě doplnit nebo opravit.",
      fieldErrors: {
        purchaserName: fieldErrors.purchaserName?.[0],
        purchaserEmail: fieldErrors.purchaserEmail?.[0],
        validUntil: fieldErrors.validUntil?.[0],
        internalNote: fieldErrors.internalNote?.[0],
      },
    };
  }

  const area = resolveActionArea(session.role, parsed.data.area);
  const actorUserId = session.sub;

  try {
    await updateVoucherOperationalDetails({
      voucherId: parsed.data.voucherId,
      purchaserName: parsed.data.purchaserName,
      purchaserEmail: parsed.data.purchaserEmail,
      validUntil: parsed.data.validUntil ?? null,
      internalNote: parsed.data.internalNote,
      updatedByUserId: actorUserId,
      expectedUpdatedAt: new Date(parsed.data.expectedUpdatedAt),
    });
  } catch (error) {
    if (error instanceof VoucherOperationError && error.code === voucherOperationErrorCodes.staleRevision) {
      return { status: "error", conflict: true, formError: "Voucher byl mezitím změněn. Vaše rozepsané údaje zůstaly zachované; načtěte aktuální stav před uložením." };
    }
    if (error instanceof VoucherOperationError && error.code === voucherOperationErrorCodes.voucherNotFound) {
      return {
        status: "error",
        formError: "Voucher se nepodařilo najít.",
      };
    }

    if (error instanceof VoucherOperationError && error.code === voucherOperationErrorCodes.invalidValidityRange) {
      return {
        status: "error",
        formError: "Provozní údaje je potřeba ještě upravit.",
        fieldErrors: {
          validUntil: "Platnost do musí být po datu začátku platnosti.",
        },
      };
    }

    await sendOwnerSystemErrorPushover({
      title: "PP Studio - systemova chyba",
      message: "Ulozeni provoznich udaju voucheru selhalo neocekavanou chybou.",
      context: {
        contextId: parsed.data.voucherId,
        voucherId: parsed.data.voucherId,
      },
      error,
    });

    return {
      status: "error",
      formError: "Provozní údaje voucheru se teď nepodařilo uložit. Zkuste to prosím znovu.",
    };
  }

  revalidateVoucherPaths(area, parsed.data.voucherId);

  return {
    status: "success",
    successMessage: "Provozní údaje voucheru jsou uložené.",
  };
}

export async function cancelVoucherAction(
  _previousState: CancelVoucherActionState,
  formData: FormData,
): Promise<CancelVoucherActionState> {
  const session = await requireRole([AdminRole.OWNER, AdminRole.SALON]);
  const parsed = cancelVoucherSchema.safeParse({
    area: readArea(readFormString(formData, "area")),
    voucherId: readFormString(formData, "voucherId"),
    cancelReason: readFormString(formData, "cancelReason"),
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    return {
      status: "error",
      formError: "Zrušení voucheru je potřeba ještě doplnit.",
      fieldErrors: {
        cancelReason: fieldErrors.cancelReason?.[0],
      },
    };
  }

  const area = resolveActionArea(session.role, parsed.data.area);
  const actorUserId = session.sub;

  try {
    await cancelVoucherOperationally({
      voucherId: parsed.data.voucherId,
      cancelReason: parsed.data.cancelReason,
      actorUserId,
    });
  } catch (error) {
    if (error instanceof VoucherOperationError) {
      if (error.code === voucherOperationErrorCodes.voucherNotFound) {
        return {
          status: "error",
          formError: "Voucher se nepodařilo najít.",
        };
      }

      if (error.code === voucherOperationErrorCodes.voucherAlreadyCancelled) {
        return {
          status: "error",
          formError: "Voucher už je zrušený.",
        };
      }

      if (error.code === voucherOperationErrorCodes.voucherHasRedemptions) {
        return {
          status: "error",
          formError: "Voucher už byl částečně nebo plně čerpán, proto ho nelze zrušit.",
        };
      }
    }

    await sendOwnerSystemErrorPushover({
      title: "PP Studio - systemova chyba",
      message: "Zruseni voucheru selhalo neocekavanou chybou.",
      context: {
        contextId: parsed.data.voucherId,
        voucherId: parsed.data.voucherId,
      },
      error,
    });

    return {
      status: "error",
      formError: "Voucher se teď nepodařilo zrušit. Zkuste to prosím znovu.",
    };
  }

  revalidateVoucherPaths(area, parsed.data.voucherId);

  return {
    status: "success",
    successMessage: "Voucher je zrušený a nepůjde uplatnit.",
  };
}
