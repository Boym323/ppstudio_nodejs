import { Suspense } from "react";

import { getKpiDashboardData } from "@/features/admin/lib/kpi-dashboard";
import { getKpiDateRanges, KpiDateRangeError } from "@/features/admin/lib/kpi-date-range";
import { AdminPageShell, AdminPanel } from "@/features/admin/components/admin-page-shell";
import { KpiPeriodFilter } from "@/features/admin/components/kpi-period-filter";

import { AdminKpiDashboardPage, AdminKpiDashboardSkeleton } from "./admin-kpi-dashboard-page";

export function AdminKpiDashboard({ area, searchParams }: { area: "owner" | "salon"; searchParams?: Record<string, string | string[] | undefined> }) {
  try {
    getKpiDateRanges(searchParams);
  } catch (error) {
    if (!(error instanceof KpiDateRangeError)) throw error;
    const { current } = getKpiDateRanges({});
    const path = area === "owner" ? "/admin/statistiky" : "/admin/provoz/statistiky";
    const format = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
    return <AdminPageShell eyebrow="Manažerský přehled" title="KPI a statistiky" description="Zkontrolujte vlastní časové období." compact denseIntro><AdminPanel title="Období" compact denseHeader><KpiPeriodFilter path={path} activePeriod={current.period} rangeLabel="Nebylo načteno žádné období" initialFrom={format(current.start)} initialTo={format(new Date(current.end.getTime() - 1))} /><p role="alert" className="mt-3 rounded-xl border border-rose-300/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-100">{error.message} Upravte období a odešlete znovu.</p></AdminPanel></AdminPageShell>;
  }
  return <Suspense fallback={<AdminKpiDashboardSkeleton />} key={JSON.stringify(searchParams ?? {})}><Content area={area} searchParams={searchParams} /></Suspense>;
}
async function Content({ area, searchParams }: { area: "owner" | "salon"; searchParams?: Record<string, string | string[] | undefined> }) { return <AdminKpiDashboardPage area={area} searchParams={searchParams} data={await getKpiDashboardData(area, searchParams)} />; }
