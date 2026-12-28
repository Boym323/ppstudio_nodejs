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
  const waitForAnalytics = () => expect.poll(() => page.evaluate(() =>
    JSON.stringify((window as Window & { _paq?: unknown[] })._paq ?? []),
  )).toContain("trackPageView");
  await waitForAnalytics();

  const installIndependentAnalyticsSdkMock = async () => page.evaluate(() => {
    const windowWithMock = window as Window & { __independentAnalyticsSdkMockLoaded?: boolean };
    if (windowWithMock.__independentAnalyticsSdkMockLoaded) return;
    windowWithMock.__independentAnalyticsSdkMockLoaded = true;
    sessionStorage.setItem("ppstudio-independent-analytics-sdk-loaded", "1");
    const observedKey = "ppstudio-independent-analytics-observed-urls";
    const observeCurrentUrl = () => {
      const observed = JSON.parse(sessionStorage.getItem(observedKey) ?? "[]") as string[];
      observed.push(window.location.href);
      sessionStorage.setItem(observedKey, JSON.stringify(observed));
    };
    const originalPushState = window.history.pushState.bind(window.history);
    const originalReplaceState = window.history.replaceState.bind(window.history);
    window.history.pushState = ((...args: Parameters<History["pushState"]>) => {
      const result = originalPushState(...args);
      observeCurrentUrl();
      return result;
    }) as History["pushState"];
    window.history.replaceState = ((...args: Parameters<History["replaceState"]>) => {
      const result = originalReplaceState(...args);
      observeCurrentUrl();
      return result;
    }) as History["replaceState"];
    window.addEventListener("popstate", observeCurrentUrl);
  });
  // Značka SDK přežije změnu historie ve stejném dokumentu, ale ne načtení nového.
  const hasSdkMock = () => page.evaluate(() => "__independentAnalyticsSdkMockLoaded" in window);
  await installIndependentAnalyticsSdkMock();
  const safeProbeUrl = new URL("/rezervace?source=history-sdk-probe", page.url()).href;
  await page.evaluate(() => history.pushState({}, "", "/rezervace?source=history-sdk-probe"));
  await expect(page).toHaveURL(/source=history-sdk-probe/);
  expect(await page.evaluate(() => sessionStorage.getItem("ppstudio-independent-analytics-sdk-loaded"))).toBe("1");
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("ppstudio-independent-analytics-observed-urls") ?? "[]") as string[]))
    .toContain(safeProbeUrl);
  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/rezervace" && !url.searchParams.has("voucher"));

  expect(await hasSdkMock()).toBe(true);
  await Promise.all([
    page.waitForURL((url) => url.searchParams.get("voucher") === syntheticVoucherCode),
    page.evaluate((code) => history.pushState({}, "", `/rezervace?voucher=${code}&source=voucher`), syntheticVoucherCode),
  ]);
  expect(await hasSdkMock()).toBe(false);
  await expect(page).toHaveURL((url) => url.searchParams.get("voucher") === syntheticVoucherCode);

  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/rezervace" && !url.searchParams.has("voucher"));
  await waitForAnalytics();
  await installIndependentAnalyticsSdkMock();
  const syntheticToken = "local-synthetic-token";
  expect(await hasSdkMock()).toBe(true);
  await Promise.all([
    page.waitForURL((url) => url.searchParams.get("token") === syntheticToken),
    page.evaluate((token) => history.replaceState({}, "", `/rezervace?token=${token}`), syntheticToken),
  ]);
  expect(await hasSdkMock()).toBe(false);

  const analyticsCommands = await page.evaluate(() => JSON.stringify((window as Window & { _paq?: unknown[] })._paq ?? []));
  expect(analyticsCommands).not.toContain(syntheticVoucherCode);
  expect(analyticsCommands).not.toContain(syntheticToken);
  expect(JSON.stringify(externalRequests)).not.toContain(syntheticVoucherCode);
  expect(JSON.stringify(externalRequests)).not.toContain(syntheticToken);
  const observedUrls = await page.evaluate(() => JSON.parse(sessionStorage.getItem("ppstudio-independent-analytics-observed-urls") ?? "[]") as string[]);
  expect(observedUrls).toContain(safeProbeUrl);
  expect(JSON.stringify(observedUrls)).not.toContain(syntheticVoucherCode);
  expect(JSON.stringify(observedUrls)).not.toContain(syntheticToken);
  await expect(page).toHaveURL((url) => url.searchParams.get("token") === syntheticToken);
  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/rezervace");
  await page.goBack();
  await expect(page).toHaveURL((url) => url.pathname === "/");
});

test("přímé ověření voucheru odešle jen bezpečné požadavky Matomo bez externích SDK", async ({ page }) => {
  const externalRequests: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
  const matomo: URLSearchParams[] = [];
  await page.route("https://**/*", async (route) => {
    const request = route.request();
    const body = request.postData() ?? "";
    const headers = await request.allHeaders();
    externalRequests.push({ url: request.url(), body, headers });
    if (request.url() === "https://matomo.example.test/matomo.php") {
      matomo.push(new URLSearchParams(body));
      await route.fulfill({ status: 204 });
      return;
    }
    await route.abort();
  });

  await page.goto(`/vouchery/overeni?code=${syntheticVoucherCode}&utm_source=${syntheticVoucherCode}#${syntheticVoucherCode}`);

  await expect(page.getByRole("heading", { name: "Ověření dárkového poukazu" })).toBeVisible();
  await expect.poll(() => matomo.length).toBe(4);
  expect(matomo.map((body) => body.get("e_a")).sort()).toEqual(
    [null, "Otevření přes QR", "Ověření zahájeno", "Ověření neúspěšné"].sort(),
  );
  for (const body of matomo) {
    expect(body.get("url")).toBe(new URL("/vouchery/overeni", page.url()).href);
    expect(body.has("urlref")).toBe(false);
    expect(body.has("_ref")).toBe(false);
  }
  expect(externalRequests.filter((request) => request.url.includes("matomo")).every((request) => !request.headers.referer)).toBe(true);
  expect(JSON.stringify(externalRequests)).not.toContain(syntheticVoucherCode);
  await expect(page.locator('script[src*="googletagmanager"], script[src*="matomo"], script[src*="connect.facebook.net"], script[src*="clarity.ms/tag"]')).toHaveCount(0);
});
