"use server";

import { revalidatePath } from "next/cache";
import { CalendarFeedScope, SiteSettingsChangeOperation } from "@/generated/prisma/browser";
import type { SiteSettings } from "@/generated/prisma/client";
import { z } from "zod";

import { env } from "@/config/env";
import { type AdminArea } from "@/config/navigation";
import { requireAdminSectionAccess } from "@/features/admin/lib/admin-guards";
import {
  updateBookingSettingsSchema,
  updateEmailSettingsSchema,
  updatePushoverSettingsSchema,
  updateSalonSettingsSchema,
  updateVoucherSettingsSchema,
} from "@/features/admin/lib/admin-settings-validation";
import {
  activateCalendarFeed,
  deactivateCalendarFeed,
  rotateCalendarFeed,
} from "@/features/calendar/lib/calendar-feed-service";
import { prisma } from "@/lib/prisma";
import {
  isSenderEmailAllowedBySmtpPolicy,
  ensureSiteSettings,
  persistSiteSettingsSnapshot,
} from "@/lib/site-settings";
import { sendDirectOwnerPushover } from "@/lib/notifications/pushover";
import { updateSiteSettingsWithAudit } from "@/features/admin/lib/site-settings-audit";
import { isPublicMediaAsset } from "@/features/media/lib/public-media-asset";
import { autoLunchOperationSchema, getCurrentPlannerDbUser, persistAutoLunchDayMode } from "@/features/admin/lib/admin-auto-lunch";
import { runSerializableTransaction } from "@/lib/serializable-transaction";
import { getVoucherTemplateById } from "@/features/vouchers/lib/voucher-template-repository";

import { type UpdateBookingSettingsActionState } from "./update-booking-settings-action-state";
import { type UpdateCalendarFeedActionState } from "./update-calendar-feed-action-state";
import { type UpdateEmailSettingsActionState } from "./update-email-settings-action-state";
import {
  type TestPushoverActionState,
  type UpdatePushoverSettingsActionState,
} from "./update-pushover-settings-action-state";
import { type UpdateSalonSettingsActionState } from "./update-salon-settings-action-state";
import { type UpdateVoucherSettingsActionState } from "./update-voucher-settings-action-state";

function readFormString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

function readFormBoolean(formData: FormData, key: string) {
  return formData.get(key) === "1";
}

function readExpectedSettingsRevision(formData: FormData, fields: Array<keyof SiteSettings>): Partial<SiteSettings> | null {
  try {
    const raw: unknown = JSON.parse(readFormString(formData, "expectedRevision"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const values = raw as Record<string, unknown>;
    if (fields.some((field) => !Object.hasOwn(values, field))) return null;
    return Object.fromEntries(fields.map((field) => [field, values[field]])) as Partial<SiteSettings>;
  } catch {
    return null;
  }
}

function isStaleSettingsResult(value: unknown): value is { status: "stale" } {
  return typeof value === "object" && value !== null && "status" in value && value.status === "stale";
}

const settingsConflictMessage = "Tato část nastavení byla mezitím změněna. Vaše rozepsané hodnoty zůstaly zachované; načtěte aktuální stav před uložením.";
const snapshotDegradedMessage = "Databázové nastavení je uložené, ale záložní snapshot se nepodařilo obnovit. Změnu neopakujte; snapshot se obnoví při dalším úspěšném uložení nastavení.";

async function getSnapshotSuccessMessage(settings: SiteSettings, successMessage: string) {
  return (await persistSiteSettingsSnapshot(settings)) === "failed" ? snapshotDegradedMessage : successMessage;
}

function revalidateSettingsPaths() {
  for (const path of [
    "/admin/nastaveni",
    "/admin",
    "/admin/volne-terminy",
    "/admin/provoz/volne-terminy",
    "/",
    "/kontakt",
    "/faq",
    "/storno-podminky",
    "/rezervace",
    "/vouchery",
  ]) {
    revalidatePath(path);
  }
}

function revalidateCalendarFeedAdminPaths() {
  revalidatePath("/admin/nastaveni");
  revalidatePath("/admin");
}

async function getActorUserId() {
  const session = await requireAdminSectionAccess("owner", "nastaveni");
  const dbUser = await prisma.adminUser.findFirst({
    where: {
      email: {
        equals: session.email.trim(),
        mode: "insensitive",
      },
    },
    select: {
      id: true,
    },
  });

  return dbUser?.id ?? null;
}

async function getCurrentOwnerDbUser() {
  const session = await requireAdminSectionAccess("owner", "nastaveni");
  const dbUser = await prisma.adminUser.findFirst({
    where: {
      email: {
        equals: session.email.trim(),
        mode: "insensitive",
      },
    },
    select: {
      id: true,
    },
  });

  return dbUser;
}

export async function updateSalonSettingsAction(
  _previousState: UpdateSalonSettingsActionState,
  formData: FormData,
): Promise<UpdateSalonSettingsActionState> {
  const parsed = updateSalonSettingsSchema.safeParse({
    salonName: readFormString(formData, "salonName"),
    addressLine: readFormString(formData, "addressLine"),
    city: readFormString(formData, "city"),
    postalCode: readFormString(formData, "postalCode"),
    phone: readFormString(formData, "phone"),
    contactEmail: readFormString(formData, "contactEmail"),
    instagramUrl: readFormString(formData, "instagramUrl"),
    contactPhotoMediaId: readFormString(formData, "contactPhotoMediaId"),
    homePortraitMediaId: readFormString(formData, "homePortraitMediaId"),
    aboutPortraitMediaId: readFormString(formData, "aboutPortraitMediaId"),
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    return {
      status: "error",
      formError: "Zkontrolujte prosím zvýrazněná pole.",
      fieldErrors: {
        salonName: fieldErrors.salonName?.[0],
        addressLine: fieldErrors.addressLine?.[0],
        city: fieldErrors.city?.[0],
        postalCode: fieldErrors.postalCode?.[0],
        phone: fieldErrors.phone?.[0],
        contactEmail: fieldErrors.contactEmail?.[0],
        instagramUrl: fieldErrors.instagramUrl?.[0],
        contactPhotoMediaId: fieldErrors.contactPhotoMediaId?.[0],
        homePortraitMediaId: fieldErrors.homePortraitMediaId?.[0],
        aboutPortraitMediaId: fieldErrors.aboutPortraitMediaId?.[0],
      },
    };
  }

  const actorUserId = await getActorUserId();
  if (!actorUserId) return { status: "error", formError: "Aktuální OWNER účet nebyl nalezen." };
  const expected = readExpectedSettingsRevision(formData, ["salonName", "addressLine", "city", "postalCode", "phone", "contactEmail", "instagramUrl", "contactPhotoMediaId", "homePortraitMediaId", "aboutPortraitMediaId"]);
  if (!expected) return { status: "error", conflict: true, formError: settingsConflictMessage };
  const singularMedia = {
    contactPhotoMediaId: parsed.data.contactPhotoMediaId || null,
    homePortraitMediaId: parsed.data.homePortraitMediaId || null,
    aboutPortraitMediaId: parsed.data.aboutPortraitMediaId || null,
  };
  const currentSettings = await ensureSiteSettings();

  for (const [field, mediaAssetId] of Object.entries(singularMedia) as Array<[keyof typeof singularMedia, string | null]>) {
    if (mediaAssetId && mediaAssetId !== currentSettings[field] && !(await isPublicMediaAsset(mediaAssetId))) {
      return { status: "error", formError: "Pro veřejný web lze vybrat jen publikované veřejné médium.", fieldErrors: { [field]: "Vyberte publikované veřejné médium." } };
    }
  }

  const salonData = {
      ...parsed.data,
      instagramUrl: parsed.data.instagramUrl || null,
      ...singularMedia,
    };
  const savedSettings = await updateSiteSettingsWithAudit({
    actorUserId,
    operation: SiteSettingsChangeOperation.UPDATE_SALON,
    data: salonData,
    expected,
    snapshots: (current) => ({
      before: {
        salonName: current.salonName, addressLine: current.addressLine, city: current.city,
        postalCode: current.postalCode, phone: current.phone, contactEmail: current.contactEmail,
        instagramUrl: current.instagramUrl,
        contactPhotoMediaId: current.contactPhotoMediaId, homePortraitMediaId: current.homePortraitMediaId, aboutPortraitMediaId: current.aboutPortraitMediaId,
      },
      after: salonData,
    }),
  });
  if (isStaleSettingsResult(savedSettings)) return { status: "error", conflict: true, formError: settingsConflictMessage };
  const successMessage = await getSnapshotSuccessMessage(savedSettings, "Údaje salonu jsou uložené.");

  revalidateSettingsPaths();

  return {
    status: "success",
    successMessage,
  };
}

export async function updateBookingSettingsAction(
  _previousState: UpdateBookingSettingsActionState,
  formData: FormData,
): Promise<UpdateBookingSettingsActionState> {
  const parsed = updateBookingSettingsSchema.safeParse({
    bookingMinAdvanceHours: readFormString(formData, "bookingMinAdvanceHours"),
    bookingMaxAdvanceDays: readFormString(formData, "bookingMaxAdvanceDays"),
    bookingCancellationHours: readFormString(formData, "bookingCancellationHours"),
    autoLunchEnabled: readFormBoolean(formData, "autoLunchEnabled"),
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    return {
      status: "error",
      formError: "Zkontrolujte prosím pravidla rezervace.",
      fieldErrors: {
        bookingMinAdvanceHours: fieldErrors.bookingMinAdvanceHours?.[0],
        bookingMaxAdvanceDays: fieldErrors.bookingMaxAdvanceDays?.[0],
        bookingCancellationHours: fieldErrors.bookingCancellationHours?.[0],
        autoLunchEnabled: fieldErrors.autoLunchEnabled?.[0],
      },
    };
  }

  const actorUserId = await getActorUserId();
  if (!actorUserId) return { status: "error", formError: "Aktuální OWNER účet nebyl nalezen." };
  const expected = readExpectedSettingsRevision(formData, ["bookingMinAdvanceHours", "bookingMaxAdvanceDays", "bookingCancellationHours", "autoLunchEnabled"]);
  if (!expected) return { status: "error", conflict: true, formError: settingsConflictMessage };

  const savedSettings = await updateSiteSettingsWithAudit({
    actorUserId,
    operation: SiteSettingsChangeOperation.UPDATE_BOOKING_POLICY,
    data: parsed.data,
    expected,
    snapshots: (current) => ({
      before: {
        bookingMinAdvanceHours: current.bookingMinAdvanceHours,
        bookingMaxAdvanceDays: current.bookingMaxAdvanceDays,
        bookingCancellationHours: current.bookingCancellationHours,
        autoLunchEnabled: current.autoLunchEnabled,
      },
      after: parsed.data,
    }),
  });
  if (isStaleSettingsResult(savedSettings)) return { status: "error", conflict: true, formError: settingsConflictMessage };
  const successMessage = await getSnapshotSuccessMessage(savedSettings, "Globální pravidla rezervace jsou uložená.");

  revalidateSettingsPaths();

  return {
    status: "success",
    successMessage,
  };
}

export async function updateVoucherSettingsAction(
  _previousState: UpdateVoucherSettingsActionState,
  formData: FormData,
): Promise<UpdateVoucherSettingsActionState> {
  const parsed = updateVoucherSettingsSchema.safeParse({
    voucherDefaultTemplateId: readFormString(formData, "voucherDefaultTemplateId"),
    voucherDefaultValidityMonths: readFormString(formData, "voucherDefaultValidityMonths"),
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    return {
      status: "error",
      formError: "Zkontrolujte prosím nastavení voucherů.",
      fieldErrors: {
        voucherDefaultTemplateId: fieldErrors.voucherDefaultTemplateId?.[0],
        voucherDefaultValidityMonths: fieldErrors.voucherDefaultValidityMonths?.[0],
      },
    };
  }

  const template = await getVoucherTemplateById(parsed.data.voucherDefaultTemplateId);

  if (!template || template.status !== "PUBLISHED" || !template.allowedTypes.includes("VALUE")) {
    return {
      status: "error",
      formError: "Výchozí vzhled voucheru není dostupný pro nové vouchery.",
      fieldErrors: {
        voucherDefaultTemplateId: "Vyberte aktivní vzhled voucheru.",
      },
    };
  }

  const actorUserId = await getActorUserId();
  if (!actorUserId) return { status: "error", formError: "Aktuální OWNER účet nebyl nalezen." };
  const expected = readExpectedSettingsRevision(formData, ["voucherDefaultTemplateId", "voucherDefaultValidityMonths"]);
  if (!expected) return { status: "error", conflict: true, formError: settingsConflictMessage };

  const currentSettings = await ensureSiteSettings();
  let savedSettings;
  try {
    savedSettings = await updateSiteSettingsWithAudit({
      actorUserId,
      operation: SiteSettingsChangeOperation.UPDATE_VOUCHER_POLICY,
      data: { voucherDefaultTemplateId: template.id, voucherDefaultValidityMonths: parsed.data.voucherDefaultValidityMonths },
      expected,
      snapshots: (current) => ({
        before: {
          voucherDefaultTemplateId: current.voucherDefaultTemplateId,
          voucherDefaultValidityMonths: current.voucherDefaultValidityMonths,
        },
        after: { voucherDefaultTemplateId: template.id, voucherDefaultValidityMonths: parsed.data.voucherDefaultValidityMonths },
      }),
      validate: async (tx) => {
        const currentTemplate = await tx.voucherTemplate.findUnique({
          where: { id: template.id },
          select: { status: true, allowedTypes: true },
        });
        if (!currentTemplate || currentTemplate.status !== "PUBLISHED" || !currentTemplate.allowedTypes.includes("VALUE")) {
          throw new Error("Výchozí vzhled voucheru se během ukládání stal nedostupným.");
        }
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Výchozí vzhled voucheru se během ukládání stal nedostupným.") {
      return {
        status: "error",
        formError: "Výchozí vzhled voucheru už není dostupný. Obnovte stránku a vyberte jiný.",
        fieldErrors: { voucherDefaultTemplateId: "Vyberte aktivní vzhled voucheru." },
      };
    }
    throw error;
  }
  if (isStaleSettingsResult(savedSettings)) return { status: "error", conflict: true, formError: settingsConflictMessage };
  const defaultSuccessMessage = currentSettings.voucherDefaultTemplateId === template.id
    && currentSettings.voucherDefaultValidityMonths === parsed.data.voucherDefaultValidityMonths
    ? "Nastavení voucherů zůstalo beze změny."
    : "Nastavení voucherů jsou uložená.";
  const successMessage = await getSnapshotSuccessMessage(savedSettings, defaultSuccessMessage);

  revalidateSettingsPaths();

  return {
    status: "success",
    successMessage,
  };
}

/** Denní režim patří k provozní správě dostupnosti; OFF je uložený override, AUTO jej odstraní. */
export async function updateAutoLunchDayModeAction(input: { area: AdminArea; dateKey: string; mode: "AUTO" | "OFF"; operationId: string; expectedRevision: string | null }) {
  const parsed = autoLunchOperationSchema.extend({
    mode: z.enum(["AUTO", "OFF"]),
    expectedRevision: z.string().max(64).nullable(),
  }).safeParse(input);
  if (!parsed.success) return { ok: false, message: "Zadejte platné lokální datum a režim oběda." };

  const actor = await getCurrentPlannerDbUser(parsed.data.area);
  if (!actor) return { ok: false, message: "Aktuální účet pro správu volných termínů nebyl nalezen." };

  const changed = await runSerializableTransaction((tx) => persistAutoLunchDayMode(tx, {
    ...parsed.data,
    actor,
  }));

  if (changed === "stale") return { ok: false, stale: true, message: "Režim oběda se mezitím změnil. Načítám aktuální stav." };
  if (changed === true) revalidateSettingsPaths();
  return { ok: true, mode: parsed.data.mode };
}

export async function updateEmailSettingsAction(
  _previousState: UpdateEmailSettingsActionState,
  formData: FormData,
): Promise<UpdateEmailSettingsActionState> {
  const parsed = updateEmailSettingsSchema.safeParse({
    notificationAdminEmail: readFormString(formData, "notificationAdminEmail"),
    emailSenderName: readFormString(formData, "emailSenderName"),
    emailSenderEmail: readFormString(formData, "emailSenderEmail"),
    emailFooterText: readFormString(formData, "emailFooterText"),
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    return {
      status: "error",
      formError: "Zkontrolujte prosím e-mailová nastavení.",
      fieldErrors: {
        notificationAdminEmail: fieldErrors.notificationAdminEmail?.[0],
        emailSenderName: fieldErrors.emailSenderName?.[0],
        emailSenderEmail: fieldErrors.emailSenderEmail?.[0],
        emailFooterText: fieldErrors.emailFooterText?.[0],
      },
    };
  }

  const actorUserId = await getActorUserId();
  if (!actorUserId) return { status: "error", formError: "Aktuální OWNER účet nebyl nalezen." };
  const expected = readExpectedSettingsRevision(formData, ["notificationAdminEmail", "emailSenderName", "emailSenderEmail", "emailFooterText"]);
  if (!expected) return { status: "error", conflict: true, formError: settingsConflictMessage };

  if (!isSenderEmailAllowedBySmtpPolicy(parsed.data.emailSenderEmail)) {
    return {
      status: "error",
      formError:
        "Odesílatelský e-mail teď nejde uložit. V režimu EMAIL_DELIVERY_MODE=background musí odpovídat SMTP_FROM_EMAIL, jinak by doručování mohlo selhávat.",
      fieldErrors: {
        emailSenderEmail: `Použijte adresu ${env.SMTP_FROM_EMAIL} nebo upravte SMTP konfiguraci.`,
      },
    };
  }

  const emailData = {
      notificationAdminEmail: parsed.data.notificationAdminEmail,
      emailSenderName: parsed.data.emailSenderName,
      emailSenderEmail: parsed.data.emailSenderEmail,
      emailFooterText: parsed.data.emailFooterText || null,
    };
  const savedSettings = await updateSiteSettingsWithAudit({
    actorUserId,
    operation: SiteSettingsChangeOperation.UPDATE_EMAIL,
    data: emailData,
    expected,
    snapshots: (current) => ({
      before: {
        notificationAdminEmail: current.notificationAdminEmail,
        emailSenderName: current.emailSenderName,
        emailSenderEmail: current.emailSenderEmail,
        emailFooterChanged: false,
        hasEmailFooter: current.emailFooterText !== null,
      },
      after: {
        notificationAdminEmail: emailData.notificationAdminEmail,
        emailSenderName: emailData.emailSenderName,
        emailSenderEmail: emailData.emailSenderEmail,
        emailFooterChanged: current.emailFooterText !== emailData.emailFooterText,
        hasEmailFooter: emailData.emailFooterText !== null,
      },
    }),
  });
  if (isStaleSettingsResult(savedSettings)) return { status: "error", conflict: true, formError: settingsConflictMessage };
  const successMessage = await getSnapshotSuccessMessage(savedSettings, "E-mailová nastavení jsou uložená.");

  revalidateSettingsPaths();

  return {
    status: "success",
    successMessage,
  };
}

export async function updatePushoverSettingsAction(
  _previousState: UpdatePushoverSettingsActionState,
  formData: FormData,
): Promise<UpdatePushoverSettingsActionState> {
  const parsed = updatePushoverSettingsSchema.safeParse({
    pushoverUserKey: readFormString(formData, "pushoverUserKey"),
    pushoverEnabled: readFormBoolean(formData, "pushoverEnabled"),
    notifyNewBooking: readFormBoolean(formData, "notifyNewBooking"),
    notifyBookingPending: readFormBoolean(formData, "notifyBookingPending"),
    notifyBookingConfirmed: readFormBoolean(formData, "notifyBookingConfirmed"),
    notifyBookingCancelled: readFormBoolean(formData, "notifyBookingCancelled"),
    notifyBookingRescheduled: readFormBoolean(formData, "notifyBookingRescheduled"),
    notifyEmailFailed: readFormBoolean(formData, "notifyEmailFailed"),
    notifyReminderFailed: readFormBoolean(formData, "notifyReminderFailed"),
    notifySystemErrors: readFormBoolean(formData, "notifySystemErrors"),
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    return {
      status: "error",
      formError: "Zkontrolujte prosím Pushover nastavení.",
      fieldErrors: {
        pushoverUserKey: fieldErrors.pushoverUserKey?.[0],
      },
    };
  }

  const owner = await getCurrentOwnerDbUser();

  if (!owner) {
    return {
      status: "error",
      formError: "Pushover nastavení jde uložit jen k existujícímu OWNER účtu v databázi.",
    };
  }

  if (parsed.data.pushoverEnabled && !parsed.data.pushoverUserKey?.trim()) {
    return {
      status: "error",
      formError: "Pro zapnutí Pushover notifikací doplňte Pushover User Key.",
      fieldErrors: {
        pushoverUserKey: "Bez User Key není kam notifikaci poslat.",
      },
    };
  }

  await prisma.userNotificationSettings.upsert({
    where: {
      userId: owner.id,
    },
    update: {
      ...parsed.data,
      pushoverUserKey: parsed.data.pushoverUserKey?.trim() || null,
    },
    create: {
      userId: owner.id,
      ...parsed.data,
      pushoverUserKey: parsed.data.pushoverUserKey?.trim() || null,
    },
  });

  revalidatePath("/admin/nastaveni");

  return {
    status: "success",
    successMessage: "Pushover notifikace jsou uložené.",
  };
}

export async function sendPushoverTestAction(
  _previousState: TestPushoverActionState,
): Promise<TestPushoverActionState> {
  void _previousState;

  const owner = await getCurrentOwnerDbUser();

  if (!owner) {
    return {
      status: "error",
      formError: "Testovací notifikaci lze poslat jen existujícímu OWNER účtu.",
    };
  }

  const result = await sendDirectOwnerPushover(owner.id, {
    type: "SYSTEM_ERROR",
    title: "PP Studio - test Pushover",
    message: "Testovací notifikace z administrace PP Studio.",
    url: `${env.NEXT_PUBLIC_APP_URL}/admin/nastaveni`,
    priority: 0,
    context: {
      contextId: `test-${owner.id}`,
    },
  });

  switch (result.status) {
    case "sent":
      return {
        status: "success",
        successMessage: "Testovací Pushover notifikace byla odeslaná.",
      };
    case "disabled":
      return {
        status: "error",
        formError: "Pushover je vypnutý v serverové konfiguraci.",
      };
    case "missing-config":
      return {
        status: "error",
        formError: "Chybí serverová konfigurace PUSHOVER_APP_TOKEN.",
      };
    case "missing-user-key":
      return {
        status: "error",
        formError: "Nejdřív vyplňte Pushover User Key a nastavení uložte.",
      };
    case "not-owner":
      return {
        status: "error",
        formError: "Testovací notifikace je dostupná pouze pro OWNER účet.",
      };
    case "failed":
      return {
        status: "error",
        formError: "Pushover test selhal. Zkontrolujte User Key a serverové logy.",
      };
  }
}

export async function updateCalendarFeedAction(
  _previousState: UpdateCalendarFeedActionState,
  formData: FormData,
): Promise<UpdateCalendarFeedActionState> {
  const intentValue = formData.get("intent");
  const intent = typeof intentValue === "string" ? intentValue.trim() : "";

  if (intent !== "activate" && intent !== "rotate" && intent !== "deactivate") {
    return {
      status: "error",
      formError: "Neznámá akce kalendáře.",
    };
  }

  const actorUserId = await getActorUserId();

  if (intent === "activate") {
    await activateCalendarFeed(CalendarFeedScope.OWNER_BOOKINGS, actorUserId);
    revalidateCalendarFeedAdminPaths();

    return {
      status: "success",
      successMessage: "Kalendářový feed je aktivní a připravený ke zkopírování do Apple Kalendáře.",
    };
  }

  if (intent === "rotate") {
    await rotateCalendarFeed(CalendarFeedScope.OWNER_BOOKINGS, actorUserId);
    revalidateCalendarFeedAdminPaths();

    return {
      status: "success",
      successMessage: "Kalendářový odkaz byl obnovený. Starý subscription link už neplatí.",
    };
  }

  await deactivateCalendarFeed(CalendarFeedScope.OWNER_BOOKINGS, actorUserId);
  revalidateCalendarFeedAdminPaths();

  return {
    status: "success",
    successMessage: "Kalendářový feed je vypnutý. Dosavadní subscription link už nefunguje.",
  };
}
