"use client";

import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";
import type { MarketingDiagnostics } from "@/lib/analytics/marketing-diagnostics";
import { isBookingSequence, type BookingSequence } from "@/lib/analytics/booking-sequence";
import { isMetaAdAttribution, type MetaAdAttribution } from "@/lib/analytics/meta-ad-attribution-contract";
import { isMarketingPeriodReport, type MarketingPeriodDays, type MarketingPeriodReport, type MarketingPeriodRow } from "@/lib/analytics/marketing-period";

export type AnalyticsDashboardData = {
  reportingStatus: "ok" | "partial" | "disabled" | "blocked" | "error";
  reportingMessage?: string;
  bookingGoalAvailable?: boolean;
  bookingEventsAvailable?: boolean;
  bookingPageviewsAvailable?: boolean;
  visitsAvailable?: boolean;
  sourcesAvailable?: boolean;
  sourceDetailsAvailable?: boolean;
  periodLabel: string;
  marketingDiagnostics?: MarketingDiagnostics;
  visits: number;
  conversions: number;
  conversionRate: number | null;
  topSource: string;
  sources: {
    label: string;
    visits: number;
    conversions: number;
  }[];
  bookingPageviews: number;
  bookingActivity: {
    started: number;
    service: number;
    term: number;
    contact: number;
    submitted: number;
    created: number;
  };
  availabilityDiagnostics?: {
    available: boolean;
    coverageStatus: "active" | "not_measured" | "partial" | "unavailable";
    dateSelected: number | null;
    availabilityOffered: number | null;
    availabilityVisible: number | null;
    timeSelected: number | null;
    dateWithoutTimeRate: number | null;
    visibleWithoutTimeRate: number | null;
    averageOfferedTimes: number | null;
    services: Array<{ service: string; durationMinutes: number | null; averageOfferedTimes: number | null; offeredEvents: number; visibleEvents: number; selectedTimeEvents: number }> | null;
  };
  contactStepQuality: {
    started: number;
    fieldFocus: number;
    fieldInputStarted: number;
    fieldError: number;
    focusRate: number | null;
    inputRate: number | null;
    errorRate: number | null;
  };
};

type AnalyticsWidgetProps = {
  className?: string;
  enabled?: boolean;
};

type AnalyticsWidgetState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: AnalyticsDashboardData };

const numberFormatter = new Intl.NumberFormat("cs-CZ");
const percentFormatter = new Intl.NumberFormat("cs-CZ", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

function isMarketingDiagnostics(value: unknown): value is MarketingDiagnostics {
  const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  const row = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const fields = (v: unknown, keys: string[]) => row(v) && keys.every(k => count(v[k]));
  if (!row(value) || !["rawVisits", "excludedVisits"].every(k => value[k] === null || count(value[k]))) return false;
  const details = value.details;
  if (details === null) return true;
  const counts = (v: unknown) => fields(v, ["visits", "started", "timeSelected", "created"]);
  return row(details)
    && (details.metaAds === undefined || isMetaAdAttribution(details.metaAds))
    && (details.bookingSequence === undefined || (isBookingSequence(details.bookingSequence)
      && typeof value.rawVisits === "number" && typeof value.excludedVisits === "number"
      && details.bookingSequence.candidateVisits <= value.rawVisits - value.excludedVisits))
    && Array.isArray(details.campaigns) && details.campaigns.every(c => row(c) && typeof c.label === "string" && fields(c, ["rawVisits","filteredVisits","unresolvedVisits"]) && counts(c.total) && counts(c.direct) && counts(c.detail) && counts(c.other))
    && Array.isArray(details.sources) && details.sources.every(c => row(c) && typeof c.label === "string" && fields(c, ["rawVisits","filteredVisits"]) && counts(c.total))
    && Array.isArray(details.detailClicks) && details.detailClicks.every(c => row(c) && typeof c.label === "string" && fields(c, ["visits","reservationClicked"]))
    && Array.isArray(details.tags) && details.tags.every(t => row(t) && typeof t.key === "string" && fields(t, ["visits","unresolved"]))
    && Array.isArray(details.ctas) && details.ctas.every(c => row(c) && typeof c.label === "string" && fields(c, ["visits","timeSelected","created"]));
}

export function isAnalyticsDashboardData(value: unknown): value is AnalyticsDashboardData {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  const bookingActivity = candidate.bookingActivity;
  const availabilityDiagnostics = candidate.availabilityDiagnostics;
  const contactStepQuality = candidate.contactStepQuality;

  if (!bookingActivity || typeof bookingActivity !== "object" || Array.isArray(bookingActivity)) {
    return false;
  }
  if (!contactStepQuality || typeof contactStepQuality !== "object" || Array.isArray(contactStepQuality)) {
    return false;
  }

  const bookingActivityCandidate = bookingActivity as Record<string, unknown>;
  const contactStepQualityCandidate = contactStepQuality as Record<string, unknown>;

  return (
    (candidate.marketingDiagnostics === undefined || isMarketingDiagnostics(candidate.marketingDiagnostics)) &&
    Number.isFinite(candidate.visits) &&
    Number.isFinite(candidate.conversions) &&
    (candidate.conversionRate === null || Number.isFinite(candidate.conversionRate)) &&
    Number.isFinite(candidate.bookingPageviews) &&
    (candidate.bookingPageviewsAvailable === undefined || typeof candidate.bookingPageviewsAvailable === "boolean") &&
    (candidate.bookingGoalAvailable === undefined || typeof candidate.bookingGoalAvailable === "boolean") &&
    (candidate.bookingEventsAvailable === undefined || typeof candidate.bookingEventsAvailable === "boolean") &&
    (candidate.visitsAvailable === undefined || typeof candidate.visitsAvailable === "boolean") &&
    (candidate.sourcesAvailable === undefined || typeof candidate.sourcesAvailable === "boolean") &&
    (candidate.sourceDetailsAvailable === undefined || typeof candidate.sourceDetailsAvailable === "boolean") &&
    ["ok", "partial", "disabled", "blocked", "error"].includes(String(candidate.reportingStatus)) &&
    (candidate.reportingMessage === undefined || typeof candidate.reportingMessage === "string") &&
    typeof candidate.periodLabel === "string" &&
    typeof candidate.topSource === "string" &&
    Array.isArray(candidate.sources) &&
    candidate.sources.every(
      (source) =>
        Boolean(source) &&
        typeof source === "object" &&
        !Array.isArray(source) &&
        typeof (source as Record<string, unknown>).label === "string" &&
        Number.isFinite((source as Record<string, unknown>).visits) &&
        Number.isFinite((source as Record<string, unknown>).conversions),
    ) &&
    Number.isFinite(bookingActivityCandidate.started) &&
    Number.isFinite(bookingActivityCandidate.service) &&
    Number.isFinite(bookingActivityCandidate.term) &&
    Number.isFinite(bookingActivityCandidate.contact) &&
    Number.isFinite(bookingActivityCandidate.submitted) &&
    Number.isFinite(bookingActivityCandidate.created) &&
    Number.isFinite(contactStepQualityCandidate.started) &&
    Number.isFinite(contactStepQualityCandidate.fieldFocus) &&
    Number.isFinite(contactStepQualityCandidate.fieldInputStarted) &&
    Number.isFinite(contactStepQualityCandidate.fieldError) &&
    (contactStepQualityCandidate.focusRate === null || Number.isFinite(contactStepQualityCandidate.focusRate)) &&
    (contactStepQualityCandidate.inputRate === null || Number.isFinite(contactStepQualityCandidate.inputRate)) &&
    (contactStepQualityCandidate.errorRate === null || Number.isFinite(contactStepQualityCandidate.errorRate)) &&
    (availabilityDiagnostics === undefined || (
      Boolean(availabilityDiagnostics) && typeof availabilityDiagnostics === "object" && !Array.isArray(availabilityDiagnostics) &&
      typeof (availabilityDiagnostics as Record<string, unknown>).available === "boolean" &&
      ["active", "not_measured", "partial", "unavailable"].includes(String((availabilityDiagnostics as Record<string, unknown>).coverageStatus)) &&
      ["dateSelected", "availabilityOffered", "availabilityVisible", "timeSelected", "dateWithoutTimeRate", "visibleWithoutTimeRate", "averageOfferedTimes"].every((key) => {
        const metric = (availabilityDiagnostics as Record<string, unknown>)[key];
        return metric === null || (typeof metric === "number" && Number.isFinite(metric) && metric >= 0);
      }) &&
      ((availabilityDiagnostics as Record<string, unknown>).services === null || (
        Array.isArray((availabilityDiagnostics as Record<string, unknown>).services) &&
        ((availabilityDiagnostics as Record<string, unknown>).services as unknown[]).every((item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return false;
          const service = item as Record<string, unknown>;
          return typeof service.service === "string" &&
            (service.durationMinutes === null || (typeof service.durationMinutes === "number" && Number.isSafeInteger(service.durationMinutes) && service.durationMinutes > 0)) &&
            (service.averageOfferedTimes === null || (typeof service.averageOfferedTimes === "number" && Number.isFinite(service.averageOfferedTimes) && service.averageOfferedTimes >= 0)) &&
            [service.offeredEvents, service.visibleEvents, service.selectedTimeEvents].every((count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0);
        })
      ))
    ))
  );
}

function formatNumber(value: number) {
  return numberFormatter.format(value);
}

function formatPercent(value: number) {
  return `${percentFormatter.format(value)} %`;
}

export function getAnalyticsMetricDisplay(value: number, available = true) {
  return available ? formatNumber(value) : "Nedostupné";
}

export function getAnalyticsRateDisplay(value: number | null) {
  return value === null ? "Nedostupné" : formatPercent(value);
}

export function hasAvailableAnalyticsData(data: AnalyticsDashboardData) {
  return data.visitsAvailable === true || data.bookingGoalAvailable === true
    || data.bookingEventsAvailable === true || data.bookingPageviewsAvailable === true
    || data.sourcesAvailable === true || data.availabilityDiagnostics?.available === true || data.marketingDiagnostics?.rawVisits != null;
}

function AnalyticsRow({
  label,
  value,
  suffix = "",
  unavailableLabel = "Nedostupné",
}: {
  label: string;
  value: number | null;
  suffix?: string;
  unavailableLabel?: string;
}) {
  return (
    <div className="rounded-lg border border-white/8 bg-black/18 px-3 py-2">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium text-white/50">{label}</p>
        <p className="text-sm font-semibold tracking-tight text-white">
          {value === null ? unavailableLabel : `${formatNumber(value)}${suffix}`}
        </p>
      </div>
    </div>
  );
}

function SourcesList({ sources }: { sources: AnalyticsDashboardData["sources"] }) {
  if (sources.length === 0) {
    return (
      <p className="rounded-[1rem] border border-dashed border-white/12 bg-black/18 px-4 py-4 text-sm text-white/56">
        Zatím nejsou dostupná data o zdrojích.
      </p>
    );
  }

  return (
    <div className="divide-y divide-white/7 overflow-hidden rounded-lg border border-white/8 bg-black/18">
      {sources.map((source) => (
        <div
          key={source.label}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-3 py-2"
        >
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-white">{source.label || "—"}</p>
            <p className="mt-0.5 text-xs text-white/42">
              {formatNumber(source.conversions)} konverzí cíle
            </p>
          </div>
          <p className="text-right text-sm font-semibold tabular-nums text-white">
            {formatNumber(source.visits)}
          </p>
        </div>
      ))}
    </div>
  );
}

export function AnalyticsWidget({
  className,
  enabled = true,
}: AnalyticsWidgetProps) {
  const [state, setState] = useState<AnalyticsWidgetState>({ status: "loading" });

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const controller = new AbortController();

    async function loadAnalytics() {
      try {
        const response = await fetch("/api/admin/analytics", {
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error("Analytics request failed.");
        }

        const payload: unknown = await response.json();

        if (!isAnalyticsDashboardData(payload)) {
          throw new Error("Analytics payload is invalid.");
        }

        setState({
          status: "ready",
          data: payload,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }

        if (process.env.NODE_ENV === "development") {
          console.warn("Analytics widget failed to load.", error);
        }

        setState({ status: "error" });
      }
    }

    void loadAnalytics();

    return () => {
      controller.abort();
    };
  }, [enabled]);

  return (
    <section
      className={cn(
        "rounded-[1.05rem] border border-white/8 bg-zinc-900/88 p-4 shadow-[0_12px_32px_rgba(0,0,0,0.16)]",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[0.72rem] font-semibold uppercase tracking-[0.24em] text-[var(--color-accent-soft)]">
            Výkon webu
          </p>
          <p className="mt-1 text-sm leading-5 text-white/56">
            Orientační výkon webu a rezervačního flow.
          </p>
        </div>
      </div>

      {!enabled ? (
        <div className="mt-3 rounded-lg border border-white/10 bg-black/18 px-3 py-3 text-sm text-white/62">
          Matomo není nakonfigurované.
        </div>
      ) : null}

      {enabled && state.status === "loading" ? (
        <div className="mt-3 rounded-lg border border-dashed border-white/12 bg-white/[0.03] px-3 py-3 text-sm text-white/62">
          Načítání návštěvnosti…
        </div>
      ) : null}

      {enabled && state.status === "error" ? (
        <div className="mt-3 rounded-lg border border-red-300/18 bg-red-500/10 px-3 py-3 text-sm text-red-50">
          Data návštěvnosti nejsou dočasně dostupná.
        </div>
      ) : null}

      {enabled && state.status === "ready" ? (
        state.data.reportingStatus !== "ok" && state.data.reportingStatus !== "partial" && !hasAvailableAnalyticsData(state.data) ? (
          <div className="mt-3 rounded-lg border border-amber-300/18 bg-amber-400/10 px-3 py-3 text-sm text-amber-50">
            {state.data.reportingMessage || "Matomo reporting není teď dostupný."}
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            {state.data.reportingStatus !== "ok" ? (
              <div className="rounded-lg border border-amber-300/18 bg-amber-400/10 px-3 py-3 text-sm text-amber-50">
                {state.data.reportingMessage || "Některé údaje o rezervacích mohou být neúplné."}
              </div>
            ) : null}
            {state.data.marketingDiagnostics && (
              <div className="grid grid-cols-2 gap-2">
                <AnalyticsMetric label="celkem v Matomu" value={state.data.marketingDiagnostics.rawVisits === null ? "Nedostupné" : formatNumber(state.data.marketingDiagnostics.rawVisits)} />
                <AnalyticsMetric label="vyloučené" value={state.data.marketingDiagnostics.excludedVisits === null ? "Nedostupné" : formatNumber(state.data.marketingDiagnostics.excludedVisits)} />
              </div>
            )}
            <p className="text-xs leading-5 text-white/52">Přehled vylučuje podezřelé návštěvy ze sítě Facebook, Inc. s Linuxem. Jde o odhad, nikoli spolehlivou identifikaci robotů; úplná data zůstávají v Matomu.</p>
            <div className="grid grid-cols-3 gap-2">
              <AnalyticsMetric label="po filtraci" value={getAnalyticsMetricDisplay(state.data.visits, state.data.visitsAvailable !== false)} />
              <AnalyticsMetric label="konverze cíle" value={getAnalyticsMetricDisplay(state.data.conversions, state.data.bookingGoalAvailable !== false)} />
              <AnalyticsMetric label="míra" value={getAnalyticsRateDisplay(state.data.bookingGoalAvailable === false || state.data.visitsAvailable === false ? null : state.data.conversionRate)} />
            </div>

            <details className="group rounded-lg border border-white/8 bg-black/16 px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium text-[var(--color-accent-soft)] outline-none transition group-open:text-white">
                Zobrazit analytiku
              </summary>
              <div className="mt-3 space-y-3">
                <MarketingOverview data={state.data.marketingDiagnostics} />
                <p className="text-sm text-white/72">
                  Nejsilnější zdroj návštěv po filtraci:{" "}
                  <span className="font-medium text-white">
                    {state.data.sourcesAvailable === false ? "Nedostupné" : state.data.topSource.trim().length > 0 ? state.data.topSource : "—"}
                  </span>
                </p>
                {state.data.sourceDetailsAvailable === false ? <p className="text-xs text-amber-100/80">Zobrazen je pouze dostupný souhrn zdrojů; jejich detailní pořadí není úplné.</p> : null}
                {state.data.sourcesAvailable === false ? <p className="rounded-[1rem] border border-dashed border-white/12 bg-black/18 px-4 py-4 text-sm text-white/56">Data o zdrojích návštěvnosti nejsou dostupná.</p> : <SourcesList sources={state.data.sources} />}

                <div className="space-y-2">
                  <p className="text-sm font-medium text-white">Rezervační analytika</p>
                  <BookingSequenceOverview data={state.data.marketingDiagnostics?.details?.bookingSequence} />
                  <p className="text-xs leading-5 text-white/52">
                    Počty jsou nezávislé agregáty, nikoli průchod stejných návštěv jednotlivými kroky.
                    Z jejich rozdílů nelze určit, kolik lidí rezervaci opustilo. Zobrazení stránky se mohou
                    při jedné návštěvě opakovat; ostatní řádky počítají návštěvy s danou událostí.
                    Služba zahrnuje i předvyplnění z odkazu; v historických datech mohlo samotné předvyplnění
                    znamenat také zahájení rezervace. Nově zahájení vyžaduje interakci v rezervačním toku.
                  </p>
                  <div className="grid gap-2">
                    <AnalyticsRow
                      label="Zobrazení stránky rezervace (ne návštěvy)"
                      value={state.data.bookingPageviewsAvailable === false ? null : state.data.bookingPageviews}
                    />
                    {state.data.bookingEventsAvailable !== false && (
                      <>
                        <AnalyticsRow label="Rezervace zahájena" value={state.data.bookingActivity.started} />
                        <AnalyticsRow label="Služba zvolena nebo předvyplněna" value={state.data.bookingActivity.service} />
                        <AnalyticsRow label="Čas vybrán" value={state.data.bookingActivity.term} />
                        <AnalyticsRow label="Kontakt zahájen" value={state.data.bookingActivity.contact} />
                        <AnalyticsRow label="Odeslána rezervace" value={state.data.bookingActivity.submitted} />
                        <AnalyticsRow label="Rezervace vytvořena (událost)" value={state.data.bookingActivity.created} />
                      </>
                    )}
                  </div>
                </div>

                {state.data.bookingEventsAvailable !== false && (
                  <div className="space-y-2 rounded-lg border border-white/8 bg-black/18 p-3">
                    <p className="text-sm font-medium text-white">Kvalita kontaktního kroku</p>
                    <div className="grid grid-cols-2 gap-2">
                      <AnalyticsMetric label="zahájeno" value={formatNumber(state.data.contactStepQuality.started)} />
                      <AnalyticsMetric label="fokus pole" value={formatNumber(state.data.contactStepQuality.fieldFocus)} />
                      <AnalyticsMetric
                        label="začátek vyplnění"
                        value={formatNumber(state.data.contactStepQuality.fieldInputStarted)}
                      />
                      <AnalyticsMetric label="chyba pole" value={formatNumber(state.data.contactStepQuality.fieldError)} />
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <AnalyticsMetric label="fokus %" value={getAnalyticsRateDisplay(state.data.contactStepQuality.focusRate)} />
                      <AnalyticsMetric label="vyplnění %" value={getAnalyticsRateDisplay(state.data.contactStepQuality.inputRate)} />
                      <AnalyticsMetric label="chyba %" value={getAnalyticsRateDisplay(state.data.contactStepQuality.errorRate)} />
                    </div>
                  </div>
                )}

                <div className="space-y-2 rounded-lg border border-white/8 bg-black/18 p-3">
                  <p className="text-sm font-medium text-white">Výběr termínu</p>
                  {!state.data.availabilityDiagnostics?.available ? (
                    <p className="text-sm text-white/60">
                      {state.data.availabilityDiagnostics?.coverageStatus === "partial"
                        ? "Částečné pokrytí diagnostiky; poměry nejsou dostupné."
                        : state.data.availabilityDiagnostics?.coverageStatus === "unavailable"
                          ? "Diagnostika nyní není dostupná."
                          : "Neměřeno v tomto období."}
                    </p>
                  ) : (
                    <div className="grid gap-2">
                      <AnalyticsRow label="Návštěvy s výběrem data" value={state.data.availabilityDiagnostics.dateSelected} />
                      <AnalyticsRow label="Návštěvy s nabídkou hodin" value={state.data.availabilityDiagnostics.availabilityOffered} />
                      <AnalyticsRow label="Návštěvy s viditelnými hodinami" value={state.data.availabilityDiagnostics.availabilityVisible} />
                      <AnalyticsRow label="Návštěvy s výběrem času" value={state.data.availabilityDiagnostics.timeSelected} />
                      <AnalyticsRow label="Datum bez výběru času" value={state.data.availabilityDiagnostics.dateWithoutTimeRate} suffix=" %" unavailableLabel="Neměřeno" />
                      <AnalyticsRow label="Viditelné hodiny bez výběru času" value={state.data.availabilityDiagnostics.visibleWithoutTimeRate} suffix=" %" unavailableLabel="Neměřeno" />
                      <AnalyticsRow label="Průměr nabídnutých časů" value={state.data.availabilityDiagnostics.averageOfferedTimes} unavailableLabel={state.data.availabilityDiagnostics.services === null ? "Nedostupné" : "Neměřeno"} />
                      {state.data.availabilityDiagnostics.services === null ? (
                        <p className="text-sm text-white/60">Úplný rozpad služeb není dostupný.</p>
                      ) : state.data.availabilityDiagnostics.services.length === 0 ? (
                        <p className="text-sm text-white/60">Rozpad služeb: Zatím bez dat.</p>
                      ) : state.data.availabilityDiagnostics.services.map((service) => (
                        <div key={`${service.service}-${service.durationMinutes ?? "unknown"}`} className="rounded-lg border border-white/8 bg-black/18 px-3 py-2">
                          <p className="text-xs font-medium text-white/70">{service.service}{service.durationMinutes ? ` · ${formatNumber(service.durationMinutes)} min` : " · délka neuvedena"}</p>
                          <p className="mt-1 text-xs text-white/50">
                            Události: nabídnuto {formatNumber(service.offeredEvents)}, viděno {formatNumber(service.visibleEvents)}, čas vybrán {formatNumber(service.selectedTimeEvents)}; průměr nabídky {service.averageOfferedTimes === null ? "nedostupný" : formatNumber(service.averageOfferedTimes)}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                  <p className="text-xs leading-5 text-white/50">Souhrny jsou počty návštěv s událostí; procenta vycházejí z průniku návštěv. Rozpad služeb uvádí počty událostí, které se mohou opakovat v jedné návštěvě.</p>
                  <p className="text-xs leading-5 text-white/50">Viditelnost tlačítka je technický odhad vykreslení, nikoli potvrzení pozornosti návštěvnice.</p>
                </div>
              </div>
            </details>
          </div>
        )
      ) : null}
      {enabled ? <div className="mt-3"><MarketingPeriodOverview /></div> : null}
    </section>
  );
}

function BookingSequenceOverview({ data }: { data?: BookingSequence }) {
  if (!data) return <p className="text-xs text-white/60">Doložená posloupnost rezervace dnes není dostupná.</p>;
  const labels = [
    ["opened", "Otevření stránky rezervace"],
    ["service", "Služba zvolena nebo předvyplněna"],
    ["time", "Výběr času"],
    ["contact", "Kontakt zahájen"],
    ["submitted", "Odeslání rezervace"],
    ["created", "Vytvoření rezervace (událost)"],
  ] as const;
  const completeLinks = data.invalidVisits === 0 && data.unlinkedVisits === 0;
  return (
    <div className="space-y-2 rounded-lg border border-white/8 bg-black/18 p-3">
      <p className="text-sm font-medium text-white">Doložená posloupnost rezervace – dnes</p>
      <p className="text-xs text-white/60">Po filtraci, nejvýše jednou za návštěvu s poslední akcí dnes. Vychází z pořadí záznamů Matomo na jednom zobrazení stránky a u navazujících kroků ze stejné služby. Nejde o počet osob, pokusů ani rezervací v databázi.</p>
      <p className="text-xs text-white/72">Návštěvy s rezervačním signálem: {formatNumber(data.candidateVisits)}. Doložené předvyplnění služby: {formatNumber(data.prefilledVisits)} (může se překrývat s ruční volbou).</p>
      {!completeLinks ? <p className="text-xs text-amber-100/80">Neplatné nebo neúplné záznamy: {formatNumber(data.invalidVisits)}; návštěvy s nenavázaným krokem: {formatNumber(data.unlinkedVisits)}. Jde o konzervativní pozorované počty, ne o odpad zákaznic. Procenta nejsou dostupná.</p> : null}
      <div className="grid gap-2">
        {labels.map(([key, label], index) => {
          const previous = index > 0 ? data.steps[labels[index - 1][0]] : 0;
          const rate = completeLinks && previous > 0 ? formatPercent(100 * data.steps[key] / previous) : null;
          return <AnalyticsRow key={key} label={label + (rate === null ? "" : " · " + rate + " doložený přechod")} value={data.steps[key]} />;
        })}
      </div>
      <p className="text-xs text-white/52">Při shodné sekundě se zachovává pořadí reportu. Obnova konceptu, změna služby nebo termínu či chybějící událost mohou přerušit doloženou posloupnost. Nedoložené pokračování samo neprokazuje opuštění rezervace.</p>
    </div>
  );
}

function MarketingOverview({ data }: { data?: MarketingDiagnostics }) {
  if (!data) return null;
  return (
    <div className="space-y-2 rounded-lg border border-white/8 bg-black/18 p-3">
      <p className="text-sm font-medium text-white">Marketingová diagnostika</p>
      {data.details === null ? <p className="text-xs text-white/60">Úplnost podrobné diagnostiky nebylo možné ověřit.</p> : (
        <>
          <p className="text-xs font-medium text-white">Výsledky kampaní – všechny vstupní stránky</p>
          <p className="text-xs text-white/60">Návštěvy po filtraci / zahájení / výběr času / vytvoření. Jde o nezávislé počty návštěv s událostí, nikoliv sekvenční funnel. Starší zahájení zahrnuje i pasivní předvyplnění.</p>
          <MarketingTable rows={data.details.campaigns.map(c => ({ label: c.label, rawVisits: c.rawVisits, total: c.total }))} />
          <MetaAdsOverview data={data.details.metaAds} />
          <p className="text-xs font-medium text-white">Výsledky zdrojů</p>
          <MarketingTable rows={data.details.sources} />
          <p className="text-xs text-white/60">Kampaně: všechny / po filtraci / s nerozbalenou MTM značkou. Cesty: návštěvy / zahájení / výběr času / vytvoření rezervace po filtraci. Neznámé názvy kampaní jsou skryty pouze v tomto přehledu; úplné názvy jsou v Matomu.</p>
          {data.details.campaigns.map(c => (
            <div key={c.label} className="rounded-lg border border-white/8 p-2 text-xs text-white/72 break-words">
              <p className="font-medium">{c.label}: {c.rawVisits} / {c.filteredVisits} / {c.unresolvedVisits}</p>
              <p>Přímý vstup do rezervace: {c.direct.visits} / {c.direct.started} / {c.direct.timeSelected} / {c.direct.created}</p>
              <p>Vstup na detail služby: {c.detail.visits} / {c.detail.started} / {c.detail.timeSelected} / {c.detail.created}</p>
              <p>Ostatní vstupy: {c.other.visits} / {c.other.started} / {c.other.timeSelected} / {c.other.created}</p>
            </div>
          ))}
          <p className="text-xs font-medium text-white">MTM v dostupných URL (všechny návštěvy / nerozbalené)</p>
          {data.details.tags.map(t => <p key={t.key} className="text-xs text-white/72">{t.key}: {t.visits} / {t.unresolved}</p>)}
          <p className="text-xs text-white/52">URL mohou být zkrácené; nezachycený parametr neprokazuje, že v odkazu chyběl. Hodnoty parametrů se zde nevypisují.</p>
          <p className="text-xs font-medium text-white">Prokliky na detail služby (návštěvy / následný rezervační proklik stejné služby)</p>
          {data.details.detailClicks.length === 0 ? <p className="text-xs text-white/60">Zatím bez zaznamenaných událostí.</p> : data.details.detailClicks.map(c => <p key={c.label} className="text-xs text-white/72 break-words">{c.label}: {c.visits} / {c.reservationClicked}</p>)}
          <p className="text-xs font-medium text-white">Rezervační CTA po filtraci</p>
          <p className="text-xs text-white/60">Návštěvy s kliknutím / pozdějším výběrem času / pozdějším vytvořením (stejná služba, pokud je v CTA uvedena). Jedna návštěva může patřit do více řádků.</p>
          {data.details.ctas.map(c => <p key={c.label} className="text-xs text-white/72 break-words">{c.label}: {c.visits} / {c.timeSelected} / {c.created}{c.visits > 0 ? " · " + formatPercent(100 * c.created / c.visits) : ""}</p>)}
        </>
      )}
    </div>
  );
}

function MetaAdsOverview({ data }: { data?: MetaAdAttribution }) {
  if (!data) return null;
  const { rawVisits, filteredVisits, assignedRaw, assignedFiltered } = data.coverage;
  return (
    <details className="rounded-lg border border-white/8 p-2" open>
      <summary className="cursor-pointer text-xs font-medium text-white">Meta – reklamní sestavy a reklamy (dnes)</summary>
      <div className="mt-2 space-y-3">
        <p className="text-xs text-white/60">Kandidátní návštěvy podle první zaznamenané URL nebo známého názvu MTM kampaně. Přiřazení vyžaduje úplnou trojici ID z ověřeného registru; nejde o důkaz autentického prokliku ani atribuci Meta Ads.</p>
        <div className="grid grid-cols-2 gap-2">
          <AnalyticsMetric label="celkem / po filtraci" value={formatNumber(rawVisits) + " / " + formatNumber(filteredVisits)} />
          <AnalyticsMetric label="přiřazeno celkem / po filtraci" value={formatNumber(assignedRaw) + " / " + formatNumber(assignedFiltered)} />
        </div>
        <p className="text-xs text-white/72">Bez přiřazení po filtraci: {formatNumber(filteredVisits - assignedFiltered)}. Pokrytí: {filteredVisits > 0 ? formatPercent(100 * assignedFiltered / filteredVisits) : "—"}</p>
        {rawVisits > 0 && assignedRaw === 0 ? <p className="text-xs text-amber-100/80">Žádnou návštěvu zatím nelze spolehlivě spojit s konkrétní reklamou. Neznamená to nulový zájem o reklamy.</p> : null}
        <p className="text-xs font-medium text-white">Ověřené kampaně podle ID</p>
        <MarketingTable rows={data.campaigns} />
        <p className="text-xs font-medium text-white">Ověřené reklamní sestavy</p>
        <MarketingTable rows={data.adsets} />
        <p className="text-xs font-medium text-white">Ověřené reklamy</p>
        <MarketingTable rows={data.ads} />
        <p className="text-xs font-medium text-white">Nepřiřazené návštěvy podle důvodu</p>
        <MarketingTable rows={data.unassigned} />
        <p className="text-xs text-white/52">Úrovně kampaně, sestavy a reklamy popisují stejné návštěvy, nesčítají se. Kroky rezervace jsou nezávislé návštěvní metriky. Staré či zkrácené URL a dosud nezařazené reklamy zůstávají bez přiřazení. Přehled neobsahuje náklady ani konverze připisované platformou Meta.</p>
      </div>
    </details>
  );
}

function MarketingTable({ rows, showRate = false }: { rows: Array<{ label: string; rawVisits: number; total: { visits: number; started: number; timeSelected: number; created: number } }>; showRate?: boolean }) {
  if (rows.length === 0) return <p className="text-xs text-white/60">Zatím bez návštěv.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs text-white/72">
        <thead><tr className="border-b border-white/10"><th scope="col" className="p-1">Zdroj</th><th scope="col" className="p-1">Celkem</th><th scope="col" className="p-1">Po filtraci</th><th scope="col" className="p-1">Zahájeno</th><th scope="col" className="p-1">Čas</th><th scope="col" className="p-1">Vytvořeno</th>{showRate ? <th scope="col" className="p-1">Podíl vytvoření</th> : null}</tr></thead>
        <tbody>{rows.map(row => (
          <tr key={row.label} className="border-b border-white/8"><th scope="row" className="p-1 font-normal break-all">{row.label}</th><td className="p-1 tabular-nums">{row.rawVisits}</td><td className="p-1 tabular-nums">{row.total.visits}</td><td className="p-1 tabular-nums">{row.total.started}</td><td className="p-1 tabular-nums">{row.total.timeSelected}</td><td className="p-1 tabular-nums">{row.total.created}</td>{showRate ? <td className="p-1 tabular-nums whitespace-nowrap">{row.total.visits > 0 ? formatPercent(100 * row.total.created / row.total.visits) : "—"}</td> : null}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function MarketingPeriodOverview() {
  const [period, setPeriod] = useState<MarketingPeriodDays | null>(null);
  const [report, setReport] = useState<MarketingPeriodReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (period === null) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/admin/analytics/marketing?days=" + period, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Marketing report unavailable");
        const payload: unknown = await response.json();
        if (!isMarketingPeriodReport(payload) || payload.days !== period) throw new Error("Invalid marketing report");
        if (!controller.signal.aborted) setReport(payload);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [period, attempt]);

  function select(days: MarketingPeriodDays) {
    setReport(null);
    setFailed(false);
    setPeriod(days);
    setAttempt(value => value + 1);
  }

  return (
    <div className="space-y-3 rounded-lg border border-white/8 bg-black/18 p-3">
      <p className="text-sm font-medium text-white">Marketing za delší období</p>
      <p className="text-xs text-white/60">Celé ukončené dny v českém čase; dnešek zůstává v denní diagnostice výše. Načítá se až po výběru období.</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Období marketingového přehledu">
        {([7, 30] as const).map(days => (
          <button key={days} type="button" aria-pressed={period === days} disabled={period !== null && !report && !failed} onClick={() => select(days)}
            className={cn("rounded-lg border border-white/15 px-3 py-2 text-sm text-white/75 disabled:opacity-50", period === days && "border-[var(--color-accent-soft)] bg-white/10 text-white")}>
            {days} dní
          </button>
        ))}
      </div>
      {period !== null && !report && !failed ? <p role="status" className="text-xs text-white/60">Načítání marketingového přehledu…</p> : null}
      {failed || report?.status === "error" ? <p role="status" className="text-xs text-amber-100/80">Historická data nejsou dostupná. Období lze vybrat znovu.</p> : null}
      {report && report.status !== "error" && report.totals ? (
        <div className="space-y-3">
          <p className="text-xs text-white/70">{report.startDate} – {report.endDate} (včetně)</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <AnalyticsMetric label="celkem" value={formatNumber(report.totals.rawVisits)} />
            <AnalyticsMetric label="po filtraci" value={formatNumber(report.totals.filteredVisits)} />
            <AnalyticsMetric label="vyloučené" value={formatNumber(report.totals.rawVisits - report.totals.filteredVisits)} />
            <AnalyticsMetric label="zahájeno" value={formatNumber(report.totals.started)} />
            <AnalyticsMetric label="výběr času" value={formatNumber(report.totals.timeSelected)} />
            <AnalyticsMetric label="vytvořeno" value={formatNumber(report.totals.created)} />
          </div>
          <p className="text-xs text-white/70">Podíl návštěv s vytvořením: {report.totals.filteredVisits > 0 ? formatPercent(100 * report.totals.created / report.totals.filteredVisits) : "—"}</p>
          <p className="text-xs text-white/60">Počty návštěv s událostí po filtraci, nikoliv počty osob nebo dokončených rezervací. Nejde o sekvenční funnel. Historické zahájení může zahrnovat pasivní předvyplnění služby.</p>
          {report.status === "partial" ? <p role="status" className="text-xs text-amber-100/80">Některé rozpady se nepodařilo ověřit; nejsou nahrazeny nulami.</p> : null}
          <p className="text-xs font-medium text-white">Kampaně – všechny vstupní stránky</p>
          {report.campaigns === null ? <p className="text-xs text-white/60">Rozpad kampaní nedostupný.</p> : <MarketingPeriodTable rows={report.campaigns} />}
          <p className="text-xs font-medium text-white">Zdroje návštěvnosti</p>
          {report.sources === null ? <p className="text-xs text-white/60">Rozpad zdrojů nedostupný.</p> : <MarketingPeriodTable rows={report.sources} />}
          <p className="text-xs text-white/52">Kampaně bez schváleného názvu jsou seskupeny. Technická kontrola MTM a prokliků zůstává v denním přehledu; úplná data jsou v Matomu.</p>
        </div>
      ) : null}
    </div>
  );
}

function MarketingPeriodTable({ rows }: { rows: MarketingPeriodRow[] }) {
  return (
    <MarketingTable showRate rows={rows.map(row => ({ label: row.label, rawVisits: row.rawVisits, total: { visits: row.filteredVisits, started: row.started, timeSelected: row.timeSelected, created: row.created } }))} />
  );
}

function AnalyticsMetric({ label, value }: { label: string; value: string }) {
  return (
    <article className="rounded-lg border border-white/8 bg-white/[0.04] px-3 py-2">
      <p className="truncate text-lg font-semibold tracking-tight text-white">{value}</p>
      <p className="mt-0.5 truncate text-[11px] font-medium text-white/44">{label}</p>
    </article>
  );
}
