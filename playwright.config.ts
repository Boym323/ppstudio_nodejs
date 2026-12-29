import { defineConfig, devices } from "@playwright/test";
import "dotenv/config";

const port = Number(process.env.PLAYWRIGHT_PORT ?? 3100);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}`;
const instanceDir = process.env.PLAYWRIGHT_INSTANCE_DIR;
const reportDir = process.env.PLAYWRIGHT_REPORT_DIR ?? "playwright-report";

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  // Browser projekty používají stejnou databázi a jejich fixtures se po testu mažou.
  // Jeden worker brání souběhu cleanupu jednoho projektu s během druhého.
  workers: 1,
  fullyParallel: false,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  outputDir: instanceDir ? `${instanceDir}/test-results` : "test-results",
  reporter: [["list"], ["json", { outputFile: instanceDir ? `${instanceDir}/results.json` : "test-results/results.json" }], ["html", { open: "never", outputFolder: reportDir }]],
  use: {
    baseURL,
    screenshot: "only-on-failure",
    trace: "on-first-retry",
  },
  webServer: {
    command: `npm run start -- --hostname 127.0.0.1 --port ${port}`,
    url: baseURL,
    reuseExistingServer: process.env.PLAYWRIGHT_REUSE_EXISTING_SERVER === "1",
    timeout: 120_000,
    env: {
      ...process.env,
      NODE_ENV: "production",
      CI: "true",
      PUSHOVER_ENABLED: "false",
      NEXT_PUBLIC_APP_URL: baseURL,
      NEXT_PUBLIC_SITE_URL: baseURL,
      NEXT_PUBLIC_MATOMO_ENABLED: "true",
      NEXT_PUBLIC_MATOMO_URL: "https://matomo.example.test/",
      NEXT_PUBLIC_MATOMO_SITE_ID: "1",
      NEXT_PUBLIC_META_PIXEL_ENABLED: "true",
      NEXT_PUBLIC_META_PIXEL_ID: "123456789",
      NEXT_PUBLIC_PPSTUDIO_E2E_ANALYTICS_STUB: "true",
      EMAIL_DELIVERY_MODE: "log",
      NEXT_TELEMETRY_DISABLED: "1",
      SITE_SETTINGS_SNAPSHOT_PATH: process.env.SITE_SETTINGS_SNAPSHOT_PATH
        ?? (instanceDir ? `${instanceDir}/site-settings-snapshot.json` : "/tmp/ppstudio-e2e-site-settings-snapshot.json"),
    },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "mobile-chrome",
      use: { ...devices["Pixel 5"] },
    },
    {
      name: "mobile-safari",
      use: { ...devices["iPhone 15"] },
    },
  ],
});
