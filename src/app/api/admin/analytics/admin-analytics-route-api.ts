import { AdminRole } from "@/generated/prisma/browser";
import { NextResponse } from "next/server";

import { getPragueLocalDate } from "@/features/booking/lib/booking-local-time";
import { getDashboardAnalytics, getMatomoReportingHealth } from "@/lib/analytics/matomo";
import { getSession } from "@/lib/auth/session";
import { sendOwnerSystemErrorPushover } from "@/lib/notifications/pushover";

const analyticsFallback = {
  reportingStatus: "error",
  visitsAvailable: false,
  sourcesAvailable: false,
  sourceDetailsAvailable: false,
  bookingGoalAvailable: false,
  bookingEventsAvailable: false,
  bookingPageviewsAvailable: false,
  periodLabel: "Dnes",
  visits: 0,
  conversions: 0,
  conversionRate: null,
  topSource: "—",
  sources: [],
  bookingPageviews: 0,
  bookingActivity: {
    started: 0,
    service: 0,
    term: 0,
    contact: 0,
    submitted: 0,
    created: 0,
  },
  funnel: { viewed: 0, service: 0, term: 0, contact: 0, submitted: 0, created: 0 },
  contactStepQuality: {
    started: 0,
    fieldFocus: 0,
    fieldInputStarted: 0,
    fieldError: 0,
    focusRate: null,
    inputRate: null,
    errorRate: null,
  },
} as const;

type AdminAnalyticsRouteApiDependencies = {
  getSession: typeof getSession;
  getMatomoReportingHealth: typeof getMatomoReportingHealth;
  getDashboardAnalytics: typeof getDashboardAnalytics;
  notifySystemError: typeof sendOwnerSystemErrorPushover;
  logAnalyticsError: (
    error: unknown,
    context: { adminUserId: string; role: AdminRole },
  ) => void;
};

export function createAdminAnalyticsRouteApi(
  dependencies: AdminAnalyticsRouteApiDependencies = {
    getSession,
    getMatomoReportingHealth,
    getDashboardAnalytics,
    notifySystemError: sendOwnerSystemErrorPushover,
    logAnalyticsError: (error, context) => {
      console.error("Admin analytics API failed", { ...context, error });
    },
  },
) {
  return {
    async GET() {
      const session = await dependencies.getSession();

      if (!session || ![AdminRole.OWNER, AdminRole.SALON].includes(session.role)) {
        return NextResponse.json(
          {
            status: "error",
            message: "Do teto sekce maji pristup jen prihlaseni admin uzivatele.",
          },
          { status: 403 },
        );
      }

      try {
        const reportDate = getPragueLocalDate(new Date());
        const [reportingHealth, analytics] = await Promise.all([
          dependencies.getMatomoReportingHealth(reportDate),
          dependencies.getDashboardAnalytics(reportDate),
        ]);
        const effectiveAnalytics = reportingHealth.status === "blocked"
          ? { ...analytics, reportingStatus: "blocked" as const }
          : reportingHealth.status !== "ok" && analytics.reportingStatus === "ok"
            ? { ...analytics, reportingStatus: "partial" as const }
            : analytics;

        const { started, ...steps } = effectiveAnalytics.bookingActivity;
        return NextResponse.json(
          {
            ...effectiveAnalytics,
            reportingMessage: [effectiveAnalytics.reportingMessage, reportingHealth.status !== "ok" ? reportingHealth.message : undefined].filter(Boolean).join(" ") || undefined,
            funnel: { viewed: started || effectiveAnalytics.bookingPageviews, ...steps },
          },
          { status: 200 },
        );
      } catch (error) {
        dependencies.logAnalyticsError(error, {
          adminUserId: session.sub,
          role: session.role,
        });

        await dependencies.notifySystemError({
          title: "PP Studio - systemova chyba",
          message: "Admin analytics API vratilo fallback kvuli neocekavane chybe.",
          context: {
            contextId: "admin-analytics-api",
            adminUserId: session.sub,
            role: session.role,
          },
          error,
        });

        return NextResponse.json(
          {
            ...analyticsFallback,
            reportingMessage: "Matomo reporting je dočasně nedostupný.",
          },
          { status: 200 },
        );
      }
    },
  };
}
