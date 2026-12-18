import assert from "node:assert/strict";
import test from "node:test";

import {
  createServiceCategorySchema,
  deleteServiceCategorySchema,
  updateServiceCategorySchema,
} from "./admin-service-category-validation";
import { changeServiceSlugSchema, createServiceSchema, updateServiceSchema } from "./admin-service-validation";

const categoryFields = {
  name: " Kategorie ",
  description: "",
  pricingDescription: "",
  pricingLayout: "LIST",
  pricingIconKey: "DROPLET",
  sortOrder: "25",
  pricingSortOrder: "30",
  isActive: true,
};

const serviceFields = {
  categoryId: "category-1",
  name: " Služba ",
  description: "",
  publicIntro: "Srozumitelný veřejný popis.",
  seoTitle: "Služba",
  seoDescription: "",
  idealFor: "",
  includes: "",
  benefits: "",
  goodToKnow: "",
  pricingShortDescription: "",
  pricingBadge: "",
  durationMinutes: "60",
  cleanupMinutes: "",
  priceFromCzk: "",
  isFeaturedOnHomepage: false,
  homepageSortOrder: "10",
  isActive: true,
  isPubliclyBookable: true,
};

test("služba a kategorie sdílejí přesná pravidla a výstup pro admin oblast, návratovou cestu a pořadí", () => {
  const service = createServiceSchema.parse({ area: "owner", returnTo: " /admin/sluzby ", ...serviceFields });
  const category = createServiceCategorySchema.parse({ area: "owner", returnTo: " /admin/kategorie ", ...categoryFields });

  assert.equal(service.area, "owner");
  assert.equal(category.area, "owner");
  assert.equal(service.returnTo, "/admin/sluzby");
  assert.equal(category.returnTo, "/admin/kategorie");
  assert.equal(changeServiceSlugSchema.parse({
    area: "owner", serviceId: "service-1", expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
    returnTo: " /admin/sluzby ", targetSlug: "nova-url",
  }).returnTo, "/admin/sluzby");
  assert.equal(deleteServiceCategorySchema.parse({ area: "salon", categoryId: "category-1", currentPath: "/admin/kategorie-sluzeb" }).area, "salon");

  for (const value of ["0", "9999", " 42 "]) {
    assert.equal(updateServiceSchema.parse({
      area: "salon", serviceId: "service-1", expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
      ...serviceFields, isPubliclyBookable: false, sortOrder: value,
    }).sortOrder, Number(value));
    assert.equal(createServiceCategorySchema.parse({ area: "owner", ...categoryFields, sortOrder: value }).sortOrder, Number(value));
    assert.equal(updateServiceCategorySchema.parse({
      area: "owner", categoryId: "category-1", expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
      ...categoryFields, sortOrder: value,
    }).sortOrder, Number(value));
  }

  for (const value of ["-1", "10000", "1.5", "abc"]) {
    const invalidService = updateServiceSchema.safeParse({
      area: "salon", serviceId: "service-1", expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
      ...serviceFields, isPubliclyBookable: false, sortOrder: value,
    });
    const invalidCategory = updateServiceCategorySchema.safeParse({
      area: "owner", categoryId: "category-1", expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
      ...categoryFields, sortOrder: value,
    });
    assert.equal(invalidService.success, false);
    assert.equal(invalidCategory.success, false);
    if (!invalidService.success && !invalidCategory.success) {
      assert.deepEqual(invalidService.error.flatten().fieldErrors.sortOrder, invalidCategory.error.flatten().fieldErrors.sortOrder);
    }
  }
});

test("create a update si ponechávají rozdílná pole, povinnost a validační hlášení", () => {
  const createService = createServiceSchema.parse({ area: "owner", ...serviceFields });
  const updateService = updateServiceSchema.parse({
    area: "owner", serviceId: "service-1", expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
    ...serviceFields, isPubliclyBookable: false, sortOrder: "0",
  });
  const createCategory = createServiceCategorySchema.parse({ area: "owner", ...categoryFields });
  const updateCategory = updateServiceCategorySchema.parse({
    area: "owner", categoryId: "category-1", expectedUpdatedAt: "2026-01-01T00:00:00.000Z", ...categoryFields,
  });

  assert.equal("sortOrder" in createService, false);
  assert.equal(updateService.sortOrder, 0);
  assert.equal("pricingSortOrder" in createCategory, true);
  assert.equal("pricingSortOrder" in updateCategory, true);
  assert.equal("expectedUpdatedAt" in createCategory, false);
  assert.equal("expectedUpdatedAt" in updateCategory, true);

  const shortPublicIntro = createServiceSchema.safeParse({ area: "owner", ...serviceFields, publicIntro: "krátké", isPubliclyBookable: true });
  const missingCategory = createServiceCategorySchema.safeParse({ area: "owner", ...categoryFields, name: "x" });
  assert.equal(shortPublicIntro.success, false);
  assert.equal(missingCategory.success, false);
  if (!shortPublicIntro.success && !missingCategory.success) {
    assert.match(shortPublicIntro.error.flatten().fieldErrors.publicIntro?.[0] ?? "", /veřejně rezervovatelná služba/i);
    assert.match(missingCategory.error.flatten().fieldErrors.name?.[0] ?? "", /název kategorie/i);
  }
});
