import assert from "node:assert/strict";
import test from "node:test";
import { AdminRole } from "@/generated/prisma/browser";

process.env.NEXT_PUBLIC_APP_NAME ??= "PP Studio";
process.env.NEXT_PUBLIC_APP_URL ??= "https://example.com";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:5432/ppstudio?schema=public";
process.env.ADMIN_SESSION_SECRET ??= "test-secret-value-with-at-least-32-chars";
process.env.ADMIN_OWNER_EMAIL ??= "owner@example.com";
process.env.ADMIN_OWNER_PASSWORD ??= "change-me-owner";
process.env.ADMIN_STAFF_EMAIL ??= "staff@example.com";
process.env.ADMIN_STAFF_PASSWORD ??= "change-me-staff";
process.env.EMAIL_DELIVERY_MODE ??= "log";

test("GET zachová dostupné agregáty a sdílí stejné datum s health sondou i přes půlnoc", async (context) => {
  const { createAdminAnalyticsRouteApi } = await import("./admin-analytics-route-api");
  context.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-16T21:59:59.999Z") });
  const reportDates: string[] = [];

  const api = createAdminAnalyticsRouteApi({
    getSession: async () => ({
      sub: "admin-1",
      role: AdminRole.OWNER,
      email: "owner@example.com",
      name: "Owner",
      iat: 1,
      exp: 999999,
    }),
    getMatomoReportingHealth: async (date) => {
      reportDates.push(date ?? "");
      context.mock.timers.tick(1);
      return { status: "blocked", message: "Matomo lockout" };
    },
    getDashboardAnalytics: async (date) => {
      reportDates.push(date ?? "");
      return {
        reportingStatus: "partial", reportingMessage: "Některá data jsou neúplná.",
        visits: 8, conversions: 2, conversionRate: 25, topSource: "Přímý vstup",
        sources: [{ label: "Přímý vstup", visits: 8, conversions: 2 }], bookingPageviews: 4,
        bookingActivity: { started: 4, service: 3, term: 2, contact: 2, submitted: 1, created: 1 },
        availabilityDiagnostics: {
          available: false, coverageStatus: "unavailable", dateSelected: null, availabilityOffered: null,
          availabilityVisible: null, timeSelected: null, dateWithoutTimeRate: null,
          visibleWithoutTimeRate: null, averageOfferedTimes: null, services: null,
        },
        contactStepQuality: { started: 2, fieldFocus: 1, fieldInputStarted: 1, fieldError: 0, focusRate: 50, inputRate: 50, errorRate: 0 },
        visitsAvailable: true, sourcesAvailable: true, sourceDetailsAvailable: false,
        bookingGoalAvailable: true, bookingEventsAvailable: true, bookingPageviewsAvailable: true, periodLabel: "Dnes",
      };
    },
    notifySystemError: async () => {
      throw new Error("notifySystemError should not run when reporting is blocked");
    },
    logAnalyticsError: () => {
      throw new Error("logAnalyticsError should not run when reporting is blocked");
    },
  });

  const response = await api.GET();
  const payload = (await response.json()) as Record<string, unknown>;

  assert.equal(response.status, 200);
  assert.deepEqual(reportDates, ["2026-07-16", "2026-07-16"]);
  assert.equal(payload.reportingStatus, "blocked");
  assert.equal(payload.visits, 8);
  assert.equal(payload.bookingPageviews, 4);
  assert.deepEqual(payload.funnel as object, { viewed: 4, service: 3, term: 2, contact: 2, submitted: 1, created: 1 });
  assert.equal((payload.bookingActivity as { started: number }).started, 4);
  assert.equal((payload.contactStepQuality as { fieldFocus: number }).fieldFocus, 1);
  assert.match(payload.reportingMessage as string, /Matomo lockout/);
});

test("GET notifies owner when analytics backend throws unexpected error", async () => {
  const { createAdminAnalyticsRouteApi } = await import("./admin-analytics-route-api");
  const notifications: Array<Record<string, unknown>> = [];
  const loggedErrors: Array<{
    error: unknown;
    context: { adminUserId: string; role: AdminRole };
  }> = [];
  const matomoTimeout = new Error("Matomo timeout");

  const api = createAdminAnalyticsRouteApi({
    getSession: async () => ({
      sub: "admin-2",
      role: AdminRole.SALON,
      email: "salon@example.com",
      name: "Salon",
      iat: 1,
      exp: 999999,
    }),
    getMatomoReportingHealth: async () => ({
      status: "ok",
      message: undefined,
    }),
    getDashboardAnalytics: async () => {
      throw matomoTimeout;
    },
    notifySystemError: async (input) => {
      notifications.push(input as unknown as Record<string, unknown>);
    },
    logAnalyticsError: (error, context) => {
      loggedErrors.push({ error, context });
    },
  });

  const response = await api.GET();
  const payload = (await response.json()) as Record<string, unknown>;

  assert.equal(response.status, 200);
  assert.equal(payload.reportingStatus, "error");
  assert.equal(loggedErrors.length, 1);
  assert.equal(loggedErrors[0]?.error, matomoTimeout);
  assert.deepEqual(loggedErrors[0]?.context, {
    adminUserId: "admin-2",
    role: AdminRole.SALON,
  });
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0]?.title, "PP Studio - systemova chyba");
  assert.equal(notifications[0]?.message, "Admin analytics API vratilo fallback kvuli neocekavane chybe.");
  assert.deepEqual(notifications[0]?.context, {
    contextId: "admin-analytics-api",
    adminUserId: "admin-2",
    role: AdminRole.SALON,
  });
});

test("GET keeps the legacy funnel alongside the new metrics", async () => {
  const { createAdminAnalyticsRouteApi } = await import("./admin-analytics-route-api");
  const bookingActivity = { started: 0, service: 3, term: 2, contact: 2, submitted: 1, created: 1 };
  const api = createAdminAnalyticsRouteApi({
    getSession: async () => ({
      sub: "admin-1", role: AdminRole.OWNER, email: "owner@example.com", name: "Owner", iat: 1, exp: 999999,
    }),
    getMatomoReportingHealth: async () => ({ status: "ok" }),
    getDashboardAnalytics: async () => ({
      reportingStatus: "partial",
      reportingMessage: "Zobrazené počty mohou být nižší než skutečné.",
      periodLabel: "Dnes", visits: 10, conversions: 1, conversionRate: 10,
      topSource: "Přímý vstup", sources: [], bookingPageviews: 5, bookingActivity,
      availabilityDiagnostics: {
        available: false, coverageStatus: "not_measured", dateSelected: null, availabilityOffered: null, availabilityVisible: null,
        timeSelected: null, dateWithoutTimeRate: null, visibleWithoutTimeRate: null,
        averageOfferedTimes: null, services: [],
      },
      contactStepQuality: {
        started: 2, fieldFocus: 2, fieldInputStarted: 2, fieldError: 0, focusRate: 100, inputRate: 100, errorRate: 0,
      },
    }),
    notifySystemError: async () => { throw new Error("Unexpected notification"); },
    logAnalyticsError: () => { throw new Error("Unexpected error"); },
  });

  const response = await api.GET();
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.reportingStatus, "partial");
  assert.match(payload.reportingMessage, /mohou být nižší/);
  assert.equal(payload.bookingPageviews, 5);
  assert.deepEqual(payload.bookingActivity, bookingActivity);
  assert.deepEqual(payload.funnel, { viewed: 5, service: 3, term: 2, contact: 2, submitted: 1, created: 1 });
});
