import assert from "node:assert/strict";
import test from "node:test";

const revision = new Date("2026-01-01T00:00:00.000Z");

function makeFormData(values: Record<string, string>) {
  const formData = new FormData();
  for (const [key, value] of Object.entries(values)) formData.set(key, value);
  return formData;
}

test("služby a kategorie zachovávají create/update, autorizaci a souběžnou ochranu revize", async (t) => {
  let allowed = true;
  let serviceWriteCount = 1;
  let categoryWriteCount = 1;
  const writes: string[] = [];
  const createdService = { id: "service-new" };
  const createdCategory = { id: "category-new" };
  const currentService = {
    id: "service-1", updatedAt: revision, categoryId: "category-1", category: { name: "Kategorie" },
    name: "Služba", publicName: null, seoTitle: null, description: null, publicIntro: null, seoDescription: null,
    idealFor: [], includes: [], benefits: [], goodToKnow: [], pricingShortDescription: null, pricingBadge: null,
    durationMinutes: 60, cleanupMinutes: 0, priceFromCzk: null, sortOrder: 10, isFeaturedOnHomepage: false,
    homepageSortOrder: 0, isActive: true, isPubliclyBookable: false,
  };
  const prisma = {
    service: {
      aggregate: async () => ({ _max: { sortOrder: 0 } }),
      findUnique: async ({ where }: { where: Record<string, string> }) => "slug" in where ? null : null,
      create: async () => { writes.push("service.create"); return createdService; },
      updateMany: async () => { writes.push("service.update"); return { count: serviceWriteCount }; },
    },
    serviceSlugAlias: { findUnique: async () => null },
    serviceCategory: {
      findUnique: async ({ where }: { where: Record<string, string> }) => "slug" in where ? null : ({ id: "category-1", name: "Kategorie", isActive: true, updatedAt: revision, _count: { services: 0 } }),
      create: async () => { writes.push("category.create"); return createdCategory; },
      updateMany: async () => { writes.push("category.update"); return { count: categoryWriteCount }; },
    },
  };
  const tx = {
    ...prisma,
    service: {
      ...prisma.service,
      findUnique: async ({ where }: { where: Record<string, string> }) => "id" in where ? currentService : null,
      updateMany: async () => { writes.push("service.update"); return { count: serviceWriteCount }; },
    },
    servicePriceChangeLog: { create: async () => undefined },
    serviceChangeLog: { create: async () => undefined },
  };
  const redirects: string[] = [];

  t.mock.module("@/features/admin/lib/admin-guards", {
    exports: {
      requireAdminSectionAccess: async (area: string, section: string) => {
        assert.ok(area === "owner" || area === "salon");
        assert.ok(section === "sluzby" || section === "kategorie-sluzeb");
        if (!allowed) throw new Error("forbidden");
        return { sub: "admin-test" };
      },
    },
  });
  t.mock.module("@/lib/prisma", { exports: { prisma } });
  t.mock.module("@/lib/serializable-transaction", { exports: { runSerializableTransaction: async (callback: (database: typeof tx) => unknown) => callback(tx) } });
  t.mock.module("@/features/admin/lib/service-audit-change", { exports: { buildServiceOperationalAuditChange: () => null } });
  t.mock.module("next/cache", { exports: { revalidatePath: () => undefined } });
  t.mock.module("next/navigation", { exports: { redirect: (path: string) => { redirects.push(path); throw new Error(`NEXT_REDIRECT:${path}`); } } });

  const services = await import("./service-actions");
  const categories = await import("./service-category-actions");
  const serviceCreate = makeFormData({
    area: "owner", returnTo: "/admin/sluzby", categoryId: "category-1", name: "Nová služba", publicName: "", description: "",
    publicIntro: "Veřejný popis služby.", seoTitle: "", seoDescription: "", idealFor: "", includes: "",
    benefits: "", goodToKnow: "", pricingShortDescription: "", pricingBadge: "", durationMinutes: "60",
    cleanupMinutes: "0", priceFromCzk: "", homepageSortOrder: "0",
  });
  const categoryCreate = makeFormData({
    area: "owner", returnTo: "/admin/kategorie-sluzeb", name: "Nová kategorie", description: "", pricingDescription: "", pricingLayout: "LIST",
    pricingIconKey: "DROPLET", sortOrder: "0", pricingSortOrder: "0",
  });
  await assert.rejects(() => services.createServiceAction({ status: "idle" }, serviceCreate), /NEXT_REDIRECT/);
  await assert.rejects(() => categories.createServiceCategoryAction({ status: "idle" }, categoryCreate), /NEXT_REDIRECT/);
  assert.deepEqual(writes, ["service.create", "category.create"]);
  assert.deepEqual(redirects, ["/admin/sluzby?serviceId=service-new", "/admin/kategorie-sluzeb?categoryId=category-new"]);

  allowed = false;
  await assert.rejects(() => services.createServiceAction({ status: "idle" }, serviceCreate), /forbidden/);
  await assert.rejects(() => categories.createServiceCategoryAction({ status: "idle" }, categoryCreate), /forbidden/);
  assert.equal(writes.length, 2, "neautorizované create nesmí zapisovat");
  allowed = true;

  const serviceUpdate = makeFormData({
    area: "owner", returnTo: "/admin/sluzby", serviceId: "service-1", expectedUpdatedAt: revision.toISOString(), categoryId: "category-1",
    name: "Upravená služba", publicIntro: "Veřejný popis služby.", durationMinutes: "60", priceFromCzk: "",
    sortOrder: "10", homepageSortOrder: "0",
  });
  const categoryUpdate = makeFormData({
    area: "owner", returnTo: "/admin/kategorie-sluzeb", categoryId: "category-1", expectedUpdatedAt: revision.toISOString(), name: "Upravená kategorie",
    description: "", pricingDescription: "", pricingLayout: "LIST", pricingIconKey: "DROPLET",
    sortOrder: "10", pricingSortOrder: "10",
  });
  const serviceUpdateResult = await services.updateServiceAction({ status: "idle" }, serviceUpdate);
  const categoryUpdateResult = await categories.updateServiceCategoryAction({ status: "idle" }, categoryUpdate);
  assert.equal(serviceUpdateResult.status, "success");
  assert.equal(categoryUpdateResult.status, "success");

  serviceWriteCount = 0;
  categoryWriteCount = 0;
  const [serviceConflict, categoryConflict] = await Promise.all([
    services.updateServiceAction({ status: "idle" }, serviceUpdate),
    categories.updateServiceCategoryAction({ status: "idle" }, categoryUpdate),
  ]);
  assert.equal(serviceConflict.conflict, true);
  assert.match(serviceConflict.formError ?? "", /Služba byla mezitím změněna/);
  assert.equal(categoryConflict.conflict, true);
  assert.match(categoryConflict.formError ?? "", /Kategorie byla mezitím změněna/);

  allowed = false;
  await assert.rejects(() => services.updateServiceAction({ status: "idle" }, serviceUpdate), /forbidden/);
  await assert.rejects(() => categories.updateServiceCategoryAction({ status: "idle" }, categoryUpdate), /forbidden/);
});
