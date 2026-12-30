"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from "recharts";

type RevenueRow = { periodStart: string; label: string; revenue: number };
type BookingRow = { periodStart: string; label: string; newBookings: number; completed: number; cancelled: number; noShow: number };

const money = new Intl.NumberFormat("cs-CZ", { style: "currency", currency: "CZK", maximumFractionDigits: 0 });
const number = new Intl.NumberFormat("cs-CZ", { maximumFractionDigits: 0 });
const compactNumber = new Intl.NumberFormat("cs-CZ", { maximumFractionDigits: 1 });

const CHART_COLORS = {
  accent: "var(--color-accent)",
  newBookings: "#60a5fa",
  completed: "#34d399",
  cancelled: "#fbbf24",
  noShow: "#fb7185",
  grid: "rgba(255, 255, 255, 0.09)",
  axis: "rgba(255, 255, 255, 0.48)",
} as const;

const bookingLabels = {
  newBookings: "Nové rezervace",
  completed: "Dokončené",
  cancelled: "Storna",
  noShow: "No-show",
} as const;

function compactMoney(value: number) {
  if (Math.abs(value) >= 1_000) return `${compactNumber.format(value / 1_000)} tis.`;
  return number.format(value);
}

function ChartTooltip({ active, label, payload, valueFormatter = number.format }: TooltipContentProps & { valueFormatter?: (value: number) => string }) {
  if (!active || !payload?.length) return null;

  return <div className="max-w-[calc(100vw-2rem)] rounded-xl border border-white/10 bg-neutral-950/95 px-3 py-2.5 text-xs text-white shadow-xl backdrop-blur">
    {label ? <p className="mb-2 font-medium text-white/70">{label}</p> : null}
    <div className="space-y-1.5">
      {payload.map((entry, index) => {
        const name = typeof entry.name === "string" ? entry.name : String(entry.name ?? "Hodnota");
        const value = Number(entry.value ?? 0);
        return <p key={`${name}-${index}`} className="flex items-center justify-between gap-5"><span className="flex items-center gap-2 text-white/75"><span className="size-2 rounded-full" style={{ backgroundColor: entry.color }} />{name}</span><span className="font-medium text-white">{valueFormatter(value)}</span></p>;
      })}
    </div>
  </div>;
}

function EmptyChart() {
  return <div className="flex h-[260px] items-center justify-center text-center text-sm text-white/60">Ve vybraném období nejsou žádná data.</div>;
}

export function RevenueTrendChart({ rows, hasData = rows.some((row) => row.revenue !== 0) }: { rows: RevenueRow[]; hasData?: boolean }) {
  if (!rows.length || !hasData) return <EmptyChart />;

  return <div className="pt-4">
    <div className="h-[232px] w-full" role="img" aria-label={`Graf vývoje tržeb s ${rows.length} chronologickými body.`}>
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer barCategoryGap="18%">
        <CartesianGrid vertical={false} stroke={CHART_COLORS.grid} />
        <XAxis dataKey="label" minTickGap={28} tickLine={false} axisLine={false} tick={{ fill: CHART_COLORS.axis, fontSize: 11 }} interval="preserveStartEnd" />
        <YAxis tickFormatter={compactMoney} tickLine={false} axisLine={false} width={52} tick={{ fill: CHART_COLORS.axis, fontSize: 11 }} />
        <Tooltip content={(props) => <ChartTooltip {...props} valueFormatter={money.format} />} cursor={{ fill: "rgba(255, 255, 255, 0.05)" }} />
        <Bar dataKey="revenue" name="Tržby" fill={CHART_COLORS.accent} radius={[4, 4, 0, 0]} maxBarSize={42} />
      </BarChart>
    </ResponsiveContainer>
    </div>
    <p className="mt-2 flex items-center gap-2 text-xs text-white/72" aria-label="Legenda grafu: Tržby"><span className="size-2 rounded-full" style={{ backgroundColor: CHART_COLORS.accent }} />Tržby</p>
  </div>;
}

export function BookingTrendChart({ rows, hasData = rows.some((row) => row.newBookings !== 0 || row.completed !== 0 || row.cancelled !== 0 || row.noShow !== 0) }: { rows: BookingRow[]; hasData?: boolean }) {
  if (!rows.length || !hasData) return <EmptyChart />;

  return <div className="h-[260px] w-full pt-4" role="img" aria-label={`Graf vývoje rezervací s ${rows.length} chronologickými body. Řady: nové rezervace podle data vytvoření, dokončené návštěvy, storna a no-show podle data návštěvy.`}>
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer barCategoryGap="18%" barGap={1}>
        <CartesianGrid vertical={false} stroke={CHART_COLORS.grid} />
        <XAxis dataKey="label" minTickGap={28} tickLine={false} axisLine={false} tick={{ fill: CHART_COLORS.axis, fontSize: 11 }} interval="preserveStartEnd" />
        <YAxis allowDecimals={false} domain={[0, "auto"]} tickLine={false} axisLine={false} width={30} tick={{ fill: CHART_COLORS.axis, fontSize: 11 }} />
        <Tooltip content={(props) => <ChartTooltip {...props} />} cursor={{ fill: "rgba(255, 255, 255, 0.05)" }} />
        <Legend verticalAlign="bottom" height={30} iconType="circle" wrapperStyle={{ color: "rgba(255, 255, 255, 0.72)", fontSize: "12px", paddingTop: "12px" }} />
        <Bar dataKey="newBookings" name={bookingLabels.newBookings} fill={CHART_COLORS.newBookings} radius={[3, 3, 0, 0]} maxBarSize={24} />
        <Bar dataKey="completed" name={bookingLabels.completed} fill={CHART_COLORS.completed} radius={[3, 3, 0, 0]} maxBarSize={24} />
        <Bar dataKey="cancelled" name={bookingLabels.cancelled} fill={CHART_COLORS.cancelled} radius={[3, 3, 0, 0]} maxBarSize={24} />
        <Bar dataKey="noShow" name={bookingLabels.noShow} fill={CHART_COLORS.noShow} radius={[3, 3, 0, 0]} maxBarSize={24} />
      </BarChart>
    </ResponsiveContainer>
  </div>;
}
