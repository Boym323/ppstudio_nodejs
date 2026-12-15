"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { type AdminArea } from "@/config/navigation";
import {
  initialUpdateServiceCategoryActionState,
  type UpdateServiceCategoryActionState,
} from "@/features/admin/actions/update-service-category-action-state";
import { requireAdminSectionAccess } from "@/features/admin/lib/admin-guards";
import {
  createServiceCategorySchema,
  deleteServiceCategorySchema,
  updateServiceCategorySchema,
} from "@/features/admin/lib/admin-service-category-validation";
import { prisma } from "@/lib/prisma";
import { getSafeAdminRedirectPath } from "@/features/admin/lib/admin-redirect";

function readFormString(formData: FormData, key: string) {
  const value = formData.get(key);

  return typeof value === "string" ? value : "";
}

function readCheckbox(formData: FormData, key: string) {
  const value = formData.get(key);

  return value === "on" || value === "true";
}

function getCategoryBasePath(area: AdminArea) {
  return area === "owner" ? "/admin/kategorie-sluzeb" : "/admin/provoz/kategorie-sluzeb";
}

function revalidateServiceCategoryPaths(area: AdminArea) {
  const categoryPath = getCategoryBasePath(area);
  const servicePath = area === "owner" ? "/admin/sluzby" : "/admin/provoz/sluzby";

  for (const path of [
    categoryPath,
    servicePath,
    "/admin",
    "/admin/provoz",
    "/sluzby",
    "/cenik",
    "/rezervace",
  ]) {
    revalidatePath(path);
  }
}

function slugifyValue(value: string) {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 80);
}

async function createUniqueCategorySlug(baseName: string) {
  const baseSlug = slugifyValue(baseName) || "kategorie";

  for (let attempt = 0; attempt < 100; attempt += 1) {
    const slug = attempt === 0 ? baseSlug : `${baseSlug}-${attempt + 1}`;
    const existing = await prisma.serviceCategory.findUnique({
      where: { slug },
      select: { id: true },
    });

    if (!existing) {
      return slug;
    }
  }

  return `${baseSlug}-${Date.now()}`;
}

async function reorderCategories(categoryId: string, direction: "up" | "down", expectedUpdatedAt: Date) {
  try {
    return await prisma.$transaction(async (tx) => {
    const categories = await tx.serviceCategory.findMany({
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
      select: { id: true, updatedAt: true },
    });

    const currentIndex = categories.findIndex((category) => category.id === categoryId);

    if (currentIndex === -1) {
      return false;
    }
    if (categories[currentIndex].updatedAt.getTime() !== expectedUpdatedAt.getTime()) return false;

    const targetIndex = direction === "up" ? currentIndex - 1 : currentIndex + 1;

    if (targetIndex < 0 || targetIndex >= categories.length) {
      return true;
    }

    const reordered = [...categories];
    const [moved] = reordered.splice(currentIndex, 1);
    reordered.splice(targetIndex, 0, moved);

    const updates = await Promise.all(
      reordered.map((category, index) =>
        tx.serviceCategory.updateMany({
          where: { id: category.id, updatedAt: categories.find((current) => current.id === category.id)!.updatedAt },
          data: { sortOrder: (index + 1) * 10 },
        }),
      ),
    );
    if (updates.some((result) => result.count !== 1)) throw new Error("CATEGORY_ORDER_REVISION_CONFLICT");
    return true;
    });
  } catch (error) {
    if (error instanceof Error && error.message === "CATEGORY_ORDER_REVISION_CONFLICT") return false;
    throw error;
  }
}

export async function createServiceCategoryAction(
  previousState: UpdateServiceCategoryActionState = initialUpdateServiceCategoryActionState,
  formData: FormData,
): Promise<UpdateServiceCategoryActionState> {
  void previousState;

  const parsed = createServiceCategorySchema.safeParse({
    area: readFormString(formData, "area"),
    returnTo: readFormString(formData, "returnTo"),
    name: readFormString(formData, "name"),
    description: readFormString(formData, "description"),
    pricingDescription: readFormString(formData, "pricingDescription"),
    pricingLayout: readFormString(formData, "pricingLayout"),
    pricingIconKey: readFormString(formData, "pricingIconKey"),
    sortOrder: readFormString(formData, "sortOrder"),
    pricingSortOrder: readFormString(formData, "pricingSortOrder"),
    isActive: readCheckbox(formData, "isActive"),
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    return {
      status: "error",
      formError: "Novou kategorii je potřeba ještě doplnit nebo opravit.",
      fieldErrors: {
        name: fieldErrors.name?.[0],
        description: fieldErrors.description?.[0],
        pricingDescription: fieldErrors.pricingDescription?.[0],
        pricingLayout: fieldErrors.pricingLayout?.[0],
        pricingIconKey: fieldErrors.pricingIconKey?.[0],
        sortOrder: fieldErrors.sortOrder?.[0],
        pricingSortOrder: fieldErrors.pricingSortOrder?.[0],
      },
    };
  }

  const area = parsed.data.area as AdminArea;
  await requireAdminSectionAccess(area, "kategorie-sluzeb");

  const slug = await createUniqueCategorySlug(parsed.data.name);
  const category = await prisma.serviceCategory.create({
    data: {
      slug,
      name: parsed.data.name,
      publicName: null,
      description: parsed.data.description || null,
      pricingDescription: parsed.data.pricingDescription || null,
      pricingLayout: parsed.data.pricingLayout,
      pricingIconKey: parsed.data.pricingIconKey,
      sortOrder: parsed.data.sortOrder,
      pricingSortOrder: parsed.data.pricingSortOrder,
      isActive: parsed.data.isActive,
    },
    select: { id: true },
  });

  revalidateServiceCategoryPaths(area);

  const basePath = getCategoryBasePath(area);
  const returnTo = getSafeAdminRedirectPath(parsed.data.returnTo, basePath);
  const separator = returnTo.includes("?") ? "&" : "?";

  redirect(`${returnTo}${separator}categoryId=${category.id}`);
}

export async function updateServiceCategoryAction(
  previousState: UpdateServiceCategoryActionState = initialUpdateServiceCategoryActionState,
  formData: FormData,
): Promise<UpdateServiceCategoryActionState> {
  void previousState;

  const parsed = updateServiceCategorySchema.safeParse({
    area: readFormString(formData, "area"),
    categoryId: readFormString(formData, "categoryId"),
    expectedUpdatedAt: readFormString(formData, "expectedUpdatedAt"),
    returnTo: readFormString(formData, "returnTo"),
    intent: readFormString(formData, "intent") || undefined,
    name: readFormString(formData, "name"),
    description: readFormString(formData, "description"),
    pricingDescription: readFormString(formData, "pricingDescription"),
    pricingLayout: readFormString(formData, "pricingLayout"),
    pricingIconKey: readFormString(formData, "pricingIconKey"),
    sortOrder: readFormString(formData, "sortOrder"),
    pricingSortOrder: readFormString(formData, "pricingSortOrder"),
    isActive: readCheckbox(formData, "isActive"),
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;

    return {
      status: "error",
      formError: "Formulář potřebuje doplnit nebo opravit.",
      fieldErrors: {
        name: fieldErrors.name?.[0],
        description: fieldErrors.description?.[0],
        pricingDescription: fieldErrors.pricingDescription?.[0],
        pricingLayout: fieldErrors.pricingLayout?.[0],
        pricingIconKey: fieldErrors.pricingIconKey?.[0],
        sortOrder: fieldErrors.sortOrder?.[0],
        pricingSortOrder: fieldErrors.pricingSortOrder?.[0],
      },
    };
  }

  const area = parsed.data.area as AdminArea;
  const basePath = getCategoryBasePath(area);
  const returnTo = getSafeAdminRedirectPath(parsed.data.returnTo, basePath);
  await requireAdminSectionAccess(area, "kategorie-sluzeb");

  const expectedUpdatedAt = new Date(parsed.data.expectedUpdatedAt);
  const category = await prisma.serviceCategory.findUnique({
    where: { id: parsed.data.categoryId },
    select: {
      id: true,
      updatedAt: true,
      _count: {
        select: {
          services: true,
        },
      },
    },
  });

  if (!category) {
    return {
      status: "error",
      formError: "Kategorii se nepodařilo najít.",
    };
  }
  if (category.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
    return { status: "error", conflict: true, formError: "Kategorie byla mezitím změněna. Vaše rozepsané údaje zůstaly zachované; načtěte aktuální stav a změny znovu zvažte." };
  }

  const updated = await prisma.serviceCategory.updateMany({
    where: { id: parsed.data.categoryId, updatedAt: expectedUpdatedAt },
    data: {
      name: parsed.data.name,
      publicName: null,
      description: parsed.data.description || null,
      pricingDescription: parsed.data.pricingDescription || null,
      pricingLayout: parsed.data.pricingLayout,
      pricingIconKey: parsed.data.pricingIconKey,
      sortOrder: parsed.data.sortOrder,
      pricingSortOrder: parsed.data.pricingSortOrder,
      isActive: parsed.data.isActive,
    },
  });
  if (updated.count !== 1) return { status: "error", conflict: true, formError: "Kategorie byla mezitím změněna. Vaše rozepsané údaje zůstaly zachované; načtěte aktuální stav a změny znovu zvažte." };

  revalidateServiceCategoryPaths(area);

  if (parsed.data.intent === "save-close") {
    redirect(returnTo);
  }

  return {
    status: "success",
    successMessage: parsed.data.isActive
      ? "Kategorie je uložená. Pořadí i název se projeví v adminu a veřejném výpisu služeb."
      : category._count.services > 0
        ? "Kategorie je vypnutá. Navázané služby zůstávají bezpečně zachované, ale veřejný web i booking ji schovají."
        : "Kategorie je vypnutá. Zůstává uložená pro případ, že ji budete chtít znovu použít.",
    category: {
      id: parsed.data.categoryId,
      name: parsed.data.name,
      description: parsed.data.description || null,
      pricingDescription: parsed.data.pricingDescription || null,
      pricingLayout: parsed.data.pricingLayout,
      pricingIconKey: parsed.data.pricingIconKey,
      sortOrder: parsed.data.sortOrder,
      pricingSortOrder: parsed.data.pricingSortOrder,
      isActive: parsed.data.isActive,
    },
  };
}

export async function setServiceCategoryActiveAction(input: {
  area: AdminArea;
  categoryId: string;
  isActive: boolean;
  expectedUpdatedAt: string;
}): Promise<{ ok: boolean }> {
  await requireAdminSectionAccess(input.area, "kategorie-sluzeb");

  const updated = await prisma.serviceCategory.updateMany({
    where: { id: input.categoryId, updatedAt: new Date(input.expectedUpdatedAt) },
    data: { isActive: input.isActive },
  });
  if (updated.count !== 1) return { ok: false };

  revalidateServiceCategoryPaths(input.area);

  return { ok: true };
}

export async function reorderServiceCategoryInlineAction(input: {
  area: AdminArea;
  categoryId: string;
  direction: "up" | "down";
  expectedUpdatedAt: string;
}): Promise<{ ok: boolean }> {
  await requireAdminSectionAccess(input.area, "kategorie-sluzeb");
  const updated = await reorderCategories(input.categoryId, input.direction, new Date(input.expectedUpdatedAt));
  if (!updated) return { ok: false };
  revalidateServiceCategoryPaths(input.area);

  return { ok: true };
}

export async function toggleServiceCategoryActiveAction(formData: FormData): Promise<void> {
  const area = readFormString(formData, "area") as AdminArea;
  const categoryId = readFormString(formData, "categoryId");
  const expectedUpdatedAt = new Date(readFormString(formData, "expectedUpdatedAt"));
  const returnTo = getSafeAdminRedirectPath(readFormString(formData, "returnTo"), getCategoryBasePath(area));
  await requireAdminSectionAccess(area, "kategorie-sluzeb");

  const category = await prisma.serviceCategory.findUnique({
    where: { id: categoryId },
    select: { id: true, isActive: true, updatedAt: true },
  });

  if (!category) {
    redirect(returnTo);
  }

  if (category.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
    const url = new URL(returnTo, "http://localhost"); url.searchParams.set("revisionConflict", "category");
    redirect(`${url.pathname}${url.search}`);
  }
  const updated = await prisma.serviceCategory.updateMany({
    where: { id: category.id, updatedAt: expectedUpdatedAt },
    data: { isActive: !category.isActive },
  });
  if (updated.count !== 1) {
    const url = new URL(returnTo, "http://localhost"); url.searchParams.set("revisionConflict", "category");
    redirect(`${url.pathname}${url.search}`);
  }

  revalidateServiceCategoryPaths(area);
  redirect(returnTo);
}

export async function moveServiceCategoryAction(formData: FormData): Promise<void> {
  const area = readFormString(formData, "area") as AdminArea;
  const categoryId = readFormString(formData, "categoryId");
  const direction = readFormString(formData, "direction") === "down" ? "down" : "up";
  const returnTo = getSafeAdminRedirectPath(readFormString(formData, "returnTo"), getCategoryBasePath(area));
  await requireAdminSectionAccess(area, "kategorie-sluzeb");

  const updated = await reorderCategories(categoryId, direction, new Date(readFormString(formData, "expectedUpdatedAt")));
  if (!updated) {
    const url = new URL(returnTo, "http://localhost"); url.searchParams.set("revisionConflict", "category");
    redirect(`${url.pathname}${url.search}`);
  }

  revalidateServiceCategoryPaths(area);
  redirect(returnTo);
}

export async function deleteServiceCategoryAction(formData: FormData): Promise<void> {
  const parsed = deleteServiceCategorySchema.safeParse({
    area: readFormString(formData, "area"),
    categoryId: readFormString(formData, "categoryId"),
    currentPath: readFormString(formData, "currentPath"),
  });

  if (!parsed.success) {
    return;
  }

  const area = parsed.data.area as AdminArea;
  await requireAdminSectionAccess(area, "kategorie-sluzeb");

  const category = await prisma.serviceCategory.findUnique({
    where: { id: parsed.data.categoryId },
    select: {
      id: true,
      name: true,
      _count: {
        select: {
          services: true,
        },
      },
    },
  });

  if (!category) {
    redirect(getSafeAdminRedirectPath(parsed.data.currentPath, getCategoryBasePath(area)));
  }

  if (category._count.services > 0) {
    redirect(getSafeAdminRedirectPath(parsed.data.currentPath, getCategoryBasePath(area)));
  }

  await prisma.serviceCategory.delete({
    where: { id: category.id },
  });

  revalidateServiceCategoryPaths(area);
  redirect(getSafeAdminRedirectPath(parsed.data.currentPath, getCategoryBasePath(area)));
}
