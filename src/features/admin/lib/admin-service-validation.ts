import { z } from "zod";

import { MAX_SERVICE_CLEANUP_MINUTES } from "@/features/booking/lib/booking-cleanup";
import { SERVICE_SLUG_MAX_LENGTH, SERVICE_SLUG_PATTERN } from "@/features/admin/lib/service-slug-validation";

export const serviceListSortValues = ["category", "name", "duration", "price", "order"] as const;
export const serviceListStatusValues = ["all", "active", "inactive"] as const;
export const serviceListBookableValues = ["all", "public", "private"] as const;
export const pricingBadgeSuggestions = [
  "PRO PRVNÍ NÁVŠTĚVU",
  "DELŠÍ VARIANTA",
  "CÍLENĚJŠÍ PÉČE",
  "INTENZIVNÍ PÉČE",
  "REGENERACE",
] as const;

export const serviceStructuredListMaxItems = 8;
export const serviceStructuredListItemMaxLength = 240;

export function normalizeServiceSeoTitle(value: string) {
  let normalized = value.trim();

  while (/\s*\|\s*pp studio\s*$/i.test(normalized)) {
    normalized = normalized.replace(/\s*\|\s*pp studio\s*$/i, "").trim();
  }

  return normalized;
}

export function getPublicBookingIntroError(publicIntro: string | null | undefined) {
  return publicIntro?.trim() && publicIntro.trim().length >= 12
    ? null
    : "Veřejně rezervovatelná služba potřebuje srozumitelný veřejný úvod (alespoň 12 znaků).";
}

const serviceSeoTitleSchema = z
  .string()
  .transform(normalizeServiceSeoTitle)
  .pipe(z.string().max(120, "SEO title je příliš dlouhý."))
  .optional()
  .or(z.literal(""));

function parseStructuredListText(value: unknown) {
  if (typeof value !== "string") {
    return [];
  }

  return value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function structuredListFieldSchema(label: string) {
  return z.preprocess(
    parseStructuredListText,
    z
      .array(
        z
          .string()
          .max(
            serviceStructuredListItemMaxLength,
            `${label}: jeden bod může mít maximálně ${serviceStructuredListItemMaxLength} znaků.`,
          ),
      )
      .max(serviceStructuredListMaxItems, `${label}: použijte maximálně ${serviceStructuredListMaxItems} bodů.`),
  );
}

const cleanupMinutesSchema = z.preprocess(
  (value) => (value === undefined || value === null || value === "" ? 0 : value),
  z.coerce
    .number({ error: "Čas na úklid zadejte v minutách." })
    .int("Čas na úklid musí být celé číslo.")
    .min(0, "Čas na úklid nesmí být záporný.")
    .max(MAX_SERVICE_CLEANUP_MINUTES, "Čas na úklid je neobvykle dlouhý. Zkontrolujte prosím hodnotu."),
);

export const serviceListSearchParamsSchema = z.object({
  query: z.string().trim().max(120).optional(),
  status: z.enum(serviceListStatusValues).optional(),
  bookable: z.enum(serviceListBookableValues).optional(),
  sort: z.enum(serviceListSortValues).optional(),
  category: z.string().trim().max(64).optional(),
  serviceId: z.string().trim().max(64).optional(),
  mode: z.enum(["list", "create"]).optional(),
  mobileDetail: z.enum(["0", "1"]).optional(),
});

export const updateServiceSchema = z.object({
  area: z.enum(["owner", "salon"]),
  serviceId: z.string().trim().min(1).max(64),
  expectedUpdatedAt: z.iso.datetime(),
  returnTo: z.string().trim().min(1).max(400).optional(),
  intent: z.enum(["save", "save-close"]).optional(),
  categoryId: z.string().trim().min(1, "Vyberte kategorii služby.").max(64),
  name: z.string().trim().min(2, "Název služby musí mít alespoň 2 znaky.").max(120, "Název služby je příliš dlouhý."),
  publicName: z.string().trim().max(120, "Veřejný název služby je příliš dlouhý.").optional().or(z.literal("")),
  description: z.string().trim().max(4000, "Detailní popis je příliš dlouhý.").optional().or(z.literal("")),
  publicIntro: z.string().trim().max(400, "Krátký popis (web + rezervace) je příliš dlouhý.").optional().or(z.literal("")),
  seoTitle: serviceSeoTitleSchema,
  seoDescription: z.string().trim().max(240, "Popis pro Google je příliš dlouhý.").optional().or(z.literal("")),
  idealFor: structuredListFieldSchema("Pro koho je služba vhodná"),
  includes: structuredListFieldSchema("Co služba obsahuje"),
  benefits: structuredListFieldSchema("Očekávaný přínos"),
  goodToKnow: structuredListFieldSchema("Dobré vědět"),
  pricingShortDescription: z
    .string()
    .trim()
    .max(240, "Krátký popis do ceníku je příliš dlouhý.")
    .optional()
    .or(z.literal("")),
  pricingBadge: z.string().trim().max(40, "Štítek do ceníku je příliš dlouhý.").optional().or(z.literal("")),
  durationMinutes: z.coerce
    .number({ error: "Délku zadejte v minutách." })
    .int("Délka musí být celé číslo.")
    .min(5, "Délka služby musí být alespoň 5 minut.")
    .max(480, "Délka služby je neobvykle dlouhá. Zkontrolujte prosím hodnotu."),
  cleanupMinutes: cleanupMinutesSchema,
  priceFromCzk: z.union([
    z.literal(""),
    z.coerce
      .number({ error: "Cenu zadejte jako celé číslo v Kč." })
      .int("Cena musí být celé číslo v Kč.")
      .min(0, "Cena nesmí být záporná.")
      .max(50000, "Cena je neobvykle vysoká. Zkontrolujte prosím hodnotu."),
  ]),
  sortOrder: z.coerce
    .number({ error: "Pořadí zadejte jako celé číslo." })
    .int("Pořadí musí být celé číslo.")
    .min(0, "Pořadí nesmí být záporné.")
    .max(9999, "Pořadí je příliš vysoké."),
  isFeaturedOnHomepage: z.boolean(),
  homepageSortOrder: z.coerce
    .number({ error: "Pořadí na homepage zadejte jako celé číslo." })
    .int("Pořadí na homepage musí být celé číslo.")
    .min(0, "Pořadí na homepage nesmí být záporné.")
    .max(9999, "Pořadí na homepage je příliš vysoké."),
  isActive: z.boolean(),
  isPubliclyBookable: z.boolean(),
}).superRefine((value, ctx) => {
  if (value.isPubliclyBookable && (!value.publicIntro || value.publicIntro.trim().length < 12)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["publicIntro"],
      message: getPublicBookingIntroError(value.publicIntro)!,
    });
  }

  if (value.isFeaturedOnHomepage && (!value.isActive || !value.isPubliclyBookable)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["homepageSortOrder"],
      message: "Na homepage vyberte jen aktivní veřejně rezervovatelnou službu.",
    });
  }
});

export const changeServiceSlugSchema = z.object({
  area: z.enum(["owner", "salon"]),
  serviceId: z.string().trim().min(1).max(64),
  expectedUpdatedAt: z.iso.datetime(),
  returnTo: z.string().trim().min(1).max(400).optional(),
  targetSlug: z.string()
    .trim()
    .min(1, "Zadejte nový slug.")
    .max(SERVICE_SLUG_MAX_LENGTH, `Slug může mít maximálně ${SERVICE_SLUG_MAX_LENGTH} znaků.`)
    .regex(SERVICE_SLUG_PATTERN, "Slug smí obsahovat pouze malá písmena, číslice a spojovníky.")
});

export const createServiceSchema = z.object({
  area: z.enum(["owner", "salon"]),
  returnTo: z.string().trim().min(1).max(400).optional(),
  categoryId: z.string().trim().min(1, "Vyberte kategorii služby.").max(64),
  name: z.string().trim().min(2, "Název služby musí mít alespoň 2 znaky.").max(120, "Název služby je příliš dlouhý."),
  publicName: z.string().trim().max(120, "Veřejný název služby je příliš dlouhý.").optional().or(z.literal("")),
  description: z.string().trim().max(4000, "Detailní popis je příliš dlouhý.").optional().or(z.literal("")),
  publicIntro: z.string().trim().max(400, "Krátký popis (web + rezervace) je příliš dlouhý.").optional().or(z.literal("")),
  seoTitle: serviceSeoTitleSchema,
  seoDescription: z.string().trim().max(240, "Popis pro Google je příliš dlouhý.").optional().or(z.literal("")),
  idealFor: structuredListFieldSchema("Pro koho je služba vhodná"),
  includes: structuredListFieldSchema("Co služba obsahuje"),
  benefits: structuredListFieldSchema("Očekávaný přínos"),
  goodToKnow: structuredListFieldSchema("Dobré vědět"),
  pricingShortDescription: z
    .string()
    .trim()
    .max(240, "Krátký popis do ceníku je příliš dlouhý.")
    .optional()
    .or(z.literal("")),
  pricingBadge: z.string().trim().max(40, "Štítek do ceníku je příliš dlouhý.").optional().or(z.literal("")),
  durationMinutes: z.coerce
    .number({ error: "Délku zadejte v minutách." })
    .int("Délka musí být celé číslo.")
    .min(5, "Délka služby musí být alespoň 5 minut.")
    .max(480, "Délka služby je neobvykle dlouhá. Zkontrolujte prosím hodnotu."),
  cleanupMinutes: cleanupMinutesSchema,
  priceFromCzk: z.union([
    z.literal(""),
    z.coerce
      .number({ error: "Cenu zadejte jako celé číslo v Kč." })
      .int("Cena musí být celé číslo v Kč.")
      .min(0, "Cena nesmí být záporná.")
      .max(50000, "Cena je neobvykle vysoká. Zkontrolujte prosím hodnotu."),
  ]),
  isFeaturedOnHomepage: z.boolean(),
  homepageSortOrder: z.coerce
    .number({ error: "Pořadí na homepage zadejte jako celé číslo." })
    .int("Pořadí na homepage musí být celé číslo.")
    .min(0, "Pořadí na homepage nesmí být záporné.")
    .max(9999, "Pořadí na homepage je příliš vysoké."),
  isActive: z.boolean(),
  isPubliclyBookable: z.boolean(),
}).superRefine((value, ctx) => {
  if (value.isPubliclyBookable && (!value.publicIntro || value.publicIntro.trim().length < 12)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["publicIntro"],
      message: "Veřejně rezervovatelná služba potřebuje srozumitelný veřejný úvod (alespoň 12 znaků).",
    });
  }

  if (value.isFeaturedOnHomepage && (!value.isActive || !value.isPubliclyBookable)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["homepageSortOrder"],
      message: "Na homepage vyberte jen aktivní veřejně rezervovatelnou službu.",
    });
  }
});

export type ServiceListSortValue = (typeof serviceListSortValues)[number];
export type ServiceListStatusValue = (typeof serviceListStatusValues)[number];
export type ServiceListBookableValue = (typeof serviceListBookableValues)[number];
export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;
