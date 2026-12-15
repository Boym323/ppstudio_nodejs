import { randomBytes } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";
import { AdminRole } from "@/generated/prisma/client";

import { cleanupE2eData, createAdminFixture, prisma } from "./helpers/fixtures";

async function loginAdmin(page: Page, email: string, password: string) {
  await page.goto("/admin/prihlaseni");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Heslo").fill(password);
  await page.getByRole("button", { name: "Přihlásit se" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

for (const viewport of [{ name: "desktop", width: 1280, height: 900 }, { name: "mobil", width: 390, height: 844 }]) {
  test(`zastaralá editace služby zachová rozepsaný text na ${viewport.name}`, async ({ page, context }) => {
    const runId = `revision-service-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const admin = await createAdminFixture(runId, AdminRole.OWNER);
    const category = await prisma.serviceCategory.create({ data: { name: `Kategorie ${runId}`, slug: `category-${runId}` } });
    const service = await prisma.service.create({
      data: { categoryId: category.id, name: `Služba ${runId}`, slug: `service-${runId}`, durationMinutes: 45, priceFromCzk: 900, publicIntro: "Dostatečně dlouhý veřejný úvod.", isActive: true, isPubliclyBookable: true },
    });
    const stalePage = await context.newPage();
    stalePage.setDefaultTimeout(10_000);

    try {
      await stalePage.setViewportSize(viewport);
      await loginAdmin(stalePage, admin.email, admin.password);
      await stalePage.goto(`/admin/sluzby?serviceId=${service.id}${viewport.width < 600 ? "&mobileDetail=1" : ""}`);
      const description = stalePage.locator('textarea[name="description"]:visible').first();
      await description.fill("Rozepsaný popis ze starého okna.");

      await prisma.service.update({
        where: { id: service.id },
        data: { priceFromCzk: 1400, durationMinutes: 75, updatedAt: new Date(Date.now() + 60_000) },
      });

      await stalePage.getByRole("button", { name: "Uložit", exact: true }).click();
      await expect(stalePage.getByText(/Služba byla mezitím změněna/)).toBeVisible();
      await expect(description).toHaveValue("Rozepsaný popis ze starého okna.");
      await stalePage.getByRole("button", { name: "Načíst aktuální stav" }).click();
      await expect(stalePage.locator('input[name="priceFromCzk"]')).toHaveValue("1400");
      await expect(stalePage.locator('input[name="durationMinutes"]')).toHaveValue("75");
      await expect(stalePage.locator('textarea[name="description"]')).not.toHaveValue("Rozepsaný popis ze starého okna.");
    } finally {
      await stalePage.close();
      await prisma.serviceChangeLog.deleteMany({ where: { serviceId: service.id } });
      await prisma.servicePriceChangeLog.deleteMany({ where: { serviceId: service.id } });
      await prisma.service.delete({ where: { id: service.id } });
      await prisma.serviceCategory.delete({ where: { id: category.id } });
      await cleanupE2eData(runId);
    }
  });

  test(`zastaralá editace kategorie zachová rozepsaný popis na ${viewport.name}`, async ({ page }) => {
    const runId = `revision-category-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const admin = await createAdminFixture(runId, AdminRole.OWNER);
    const category = await prisma.serviceCategory.create({ data: { name: `Kategorie ${runId}`, slug: `category-${runId}` } });

    try {
      await page.setViewportSize(viewport);
      await loginAdmin(page, admin.email, admin.password);
      await page.goto(`/admin/kategorie-sluzeb?categoryId=${category.id}${viewport.width < 600 ? "&mobileDetail=1" : ""}`);
      const description = page.locator('textarea[name="description"]:visible').first();
      await description.fill("Rozepsaný popis kategorie.");

      await prisma.serviceCategory.update({
        where: { id: category.id },
        data: { name: `Novější ${runId}`, isActive: false, sortOrder: 80, updatedAt: new Date(Date.now() + 60_000) },
      });

      await page.getByRole("button", { name: "Uložit", exact: true }).click();
      await expect(page.getByText(/Kategorie byla mezitím změněna/)).toBeVisible();
      await expect(description).toHaveValue("Rozepsaný popis kategorie.");
      await page.getByRole("button", { name: "Načíst aktuální stav" }).click({ noWaitAfter: true });
      await expect(page.getByRole("textbox", { name: "Název kategorie" })).toHaveValue(`Novější ${runId}`);
      await expect(page.getByText("Skrytá")).toBeVisible();
    } finally {
      await prisma.serviceCategory.delete({ where: { id: category.id } });
      await cleanupE2eData(runId);
    }
  });
}
