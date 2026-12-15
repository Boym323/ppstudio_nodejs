import { expect, test } from "@playwright/test";

const syntheticVoucherCode = "PP-2026-ABCDEF";

test("analytika neodesílá voucher URL při klientské navigaci do rezervace a zpět", async ({ page }) => {
  const externalRequests: Array<{ url: string; body: string }> = [];
  await page.addInitScript(() => {
    const containsSensitiveData = (url: URL) => (
      /^\/(?:admin(?:\/|$)|vouchery\/overeni(?:\/|$)|rezervace\/(?:sprava|storno|akce)(?:\/|$))/i.test(url.pathname)
      || Array.from(url.searchParams.keys()).some((key) => /^(?:code|voucher|token|email|e-mail|mail|phone|telefon|tel|name|jmeno|client|note|poznam)/i.test(key))
    );
    const key = "ppstudio-loaded-analytics-observed-urls";
    const observed: string[] = JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[];
    (window as Window & { __loadedAnalyticsObservedUrls?: string[] }).__loadedAnalyticsObservedUrls = observed;
    if (containsSensitiveData(new URL(window.location.href))) return;

    sessionStorage.setItem("ppstudio-loaded-analytics-initialized", "1");
    const observeCurrentUrl = () => {
      observed.push(window.location.href);
      sessionStorage.setItem(key, JSON.stringify(observed));
    };
    const originalPushState = history.pushState.bind(history);
    const originalReplaceState = history.replaceState.bind(history);
    history.pushState = ((...args: Parameters<History["pushState"]>) => {
      const result = originalPushState(...args);
      observeCurrentUrl();
      return result;
    }) as History["pushState"];
    history.replaceState = ((...args: Parameters<History["replaceState"]>) => {
      const result = originalReplaceState(...args);
      observeCurrentUrl();
      return result;
    }) as History["replaceState"];
  });
  await page.route("https://**/*", async (route) => {
    const request = route.request();
    externalRequests.push({ url: request.url(), body: request.postData() ?? "" });
    await route.abort();
  });

  await page.goto("/");
  await page.getByRole("link", { name: /Rezervovat termín/ }).first().click();
  await expect(page).toHaveURL((url) => url.pathname === "/rezervace");

  await Promise.all([
    page.waitForURL((url) => url.searchParams.get("voucher") === syntheticVoucherCode),
    page.evaluate((code) => history.pushState({}, "", `/rezervace?voucher=${code}&source=voucher`), syntheticVoucherCode),
  ]);
  await expect(page).toHaveURL((url) => url.searchParams.get("voucher") === syntheticVoucherCode);

  await page.evaluate(() => history.back());
  await expect(page).toHaveURL((url) => url.pathname === "/rezervace" && !url.searchParams.has("voucher"));
  const syntheticToken = "local-synthetic-token";
  await Promise.all([
    page.waitForURL((url) => url.searchParams.get("token") === syntheticToken),
    page.evaluate((token) => history.replaceState({}, "", `/rezervace?token=${token}`), syntheticToken),
  ]);

  const analyticsState = await page.evaluate((key) => ({
    initializedBeforeSensitiveNavigation: sessionStorage.getItem("ppstudio-loaded-analytics-initialized") === "1",
    observedUrls: JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[],
  }), "ppstudio-loaded-analytics-observed-urls");
  expect(analyticsState.initializedBeforeSensitiveNavigation).toBe(true);
  expect(JSON.stringify(analyticsState.observedUrls)).not.toContain(syntheticVoucherCode);
  expect(JSON.stringify(analyticsState.observedUrls)).not.toContain(syntheticToken);
  expect(JSON.stringify(externalRequests)).not.toContain(syntheticVoucherCode);
  expect(JSON.stringify(externalRequests)).not.toContain(syntheticToken);
  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/rezervace");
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
