import { expect, test } from "@playwright/test";

const syntheticVoucherCode = "PP-2026-ABCDEF";

test("analytika neodesílá voucher URL při klientské navigaci do rezervace a zpět", async ({ page }) => {
  const externalRequests: Array<{ url: string; body: string }> = [];
  await page.route("https://**/*", async (route) => {
    const request = route.request();
    externalRequests.push({ url: request.url(), body: request.postData() ?? "" });
    await route.abort();
  });

  await page.goto("/");
  await page.getByRole("link", { name: /Rezervovat termín/ }).first().click();
  await expect(page).toHaveURL((url) => url.pathname === "/rezervace");

  await page.evaluate((code) => {
    history.pushState({}, "", `/rezervace?voucher=${code}&source=voucher`);
  }, syntheticVoucherCode);
  await expect(page).toHaveURL((url) => url.searchParams.get("voucher") === syntheticVoucherCode);

  const analyticsQueues = await page.evaluate(() => JSON.stringify({
    dataLayer: (window as Window & { dataLayer?: unknown[] }).dataLayer ?? [],
    matomo: (window as Window & { _paq?: unknown[] })._paq ?? [],
    metaPixelQueue: (window as Window & {
      fbq?: ((...args: unknown[]) => void) & { queue?: unknown[][] };
    }).fbq?.queue ?? [],
    metaPixel: (window as Window & { __metaPixelCalls?: unknown[] }).__metaPixelCalls ?? [],
  }));
  expect(analyticsQueues).not.toContain(syntheticVoucherCode);
  expect(JSON.stringify(externalRequests)).not.toContain(syntheticVoucherCode);

  await page.evaluate(() => history.back());
  await expect(page).toHaveURL((url) => url.pathname === "/rezervace" && !url.searchParams.has("voucher"));
  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/");
});

test("přímé ověření voucheru nenačte externí analytické SDK", async ({ page }) => {
  const externalRequests: string[] = [];
  await page.route("https://**/*", async (route) => {
    externalRequests.push(route.request().url());
    await route.abort();
  });

  await page.goto(`/vouchery/overeni?code=${syntheticVoucherCode}`);

  await expect(page.getByRole("heading", { name: "Ověření dárkového poukazu" })).toBeVisible();
  expect(externalRequests.some((url) => url.includes(syntheticVoucherCode))).toBe(false);
  await expect(page.locator('script[src*="googletagmanager"], script[src*="matomo"], script[src*="connect.facebook.net"], script[src*="clarity.ms/tag"]')).toHaveCount(0);
});
