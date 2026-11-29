"use client";

import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";

export type AnalyticsDashboardData = {
  reportingStatus: "ok" | "partial" | "disabled" | "blocked" | "error";
  reportingMessage?: string;
  bookingGoalAvailable?: boolean;
  bookingEventsAvailable?: boolean;
  bookingPageviewsAvailable?: boolean;
  periodLabel: string;
  visits: number;
  conversions: number;
  conversionRate: number;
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
    services: Array<{ service: string; offeredEvents: number; visibleEvents: number; selectedTimeEvents: number }> | null;
  };
  contactStepQuality: {
    started: number;
    fieldFocus: number;
    fieldInputStarted: number;
    fieldError: number;
    focusRate: number;
    inputRate: number;
    errorRate: number;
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
    Number.isFinite(candidate.visits) &&
    Number.isFinite(candidate.conversions) &&
    Number.isFinite(candidate.conversionRate) &&
    Number.isFinite(candidate.bookingPageviews) &&
    (candidate.bookingPageviewsAvailable === undefined || typeof candidate.bookingPageviewsAvailable === "boolean") &&
    (candidate.bookingGoalAvailable === undefined || typeof candidate.bookingGoalAvailable === "boolean") &&
    (candidate.bookingEventsAvailable === undefined || typeof candidate.bookingEventsAvailable === "boolean") &&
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
    Number.isFinite(contactStepQualityCandidate.focusRate) &&
    Number.isFinite(contactStepQualityCandidate.inputRate) &&
    Number.isFinite(contactStepQualityCandidate.errorRate)
    && (availabilityDiagnostics === undefined || (typeof availabilityDiagnostics === "object" && availabilityDiagnostics !== null))
  );
}

function formatNumber(value: number) {
  return numberFormatter.format(value);
}

function formatPercent(value: number) {
  return `${percentFormatter.format(value)} %`;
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
        state.data.reportingStatus !== "ok" && state.data.reportingStatus !== "partial" ? (
          <div className="mt-3 rounded-lg border border-amber-300/18 bg-amber-400/10 px-3 py-3 text-sm text-amber-50">
            {state.data.reportingMessage || "Matomo reporting není teď dostupný."}
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            {state.data.reportingStatus === "partial" ? (
              <div className="rounded-lg border border-amber-300/18 bg-amber-400/10 px-3 py-3 text-sm text-amber-50">
                {state.data.reportingMessage || "Některé údaje o rezervacích mohou být neúplné."}
              </div>
            ) : null}
            <div className="grid grid-cols-3 gap-2">
              <AnalyticsMetric label="návštěv" value={formatNumber(state.data.visits)} />
              <AnalyticsMetric label="konverze cíle" value={state.data.bookingGoalAvailable === false ? "Nedostupné" : formatNumber(state.data.conversions)} />
              <AnalyticsMetric label="míra" value={state.data.bookingGoalAvailable === false ? "Nedostupné" : formatPercent(state.data.conversionRate)} />
            </div>

            <details className="group rounded-lg border border-white/8 bg-black/16 px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium text-[var(--color-accent-soft)] outline-none transition group-open:text-white">
                Zobrazit analytiku
              </summary>
              <div className="mt-3 space-y-3">
                <p className="text-sm text-white/72">
                  Nejsilnější zdroj návštěv:{" "}
                  <span className="font-medium text-white">
                    {state.data.topSource.trim().length > 0 ? state.data.topSource : "—"}
                  </span>
                </p>

                <SourcesList sources={state.data.sources} />

                <div className="space-y-2">
                  <p className="text-sm font-medium text-white">Rezervační analytika</p>
                  <p className="text-xs leading-5 text-white/52">
                    Jde o nezávislé agregáty, ne sekvenční funnel. Pageviewy měří zobrazení stránky /rezervace;
                    událostní řádky počítají návštěvy s danou událostí.
                  </p>
                  <div className="grid gap-2">
                    <AnalyticsRow
                      label="Zobrazení stránky rezervace"
                      value={state.data.bookingPageviewsAvailable === false ? null : state.data.bookingPageviews}
                    />
                    {state.data.bookingEventsAvailable !== false && (
                      <>
                        <AnalyticsRow label="Rezervace zahájena" value={state.data.bookingActivity.started} />
                        <AnalyticsRow label="Služba vybrána" value={state.data.bookingActivity.service} />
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
                      <AnalyticsMetric label="fokus %" value={formatPercent(state.data.contactStepQuality.focusRate)} />
                      <AnalyticsMetric label="vyplnění %" value={formatPercent(state.data.contactStepQuality.inputRate)} />
                      <AnalyticsMetric label="chyba %" value={formatPercent(state.data.contactStepQuality.errorRate)} />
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
                        <AnalyticsRow label="Průměr nabídnutých časů" value={state.data.availabilityDiagnostics.averageOfferedTimes} unavailableLabel="Neměřeno" />
                        {state.data.availabilityDiagnostics.services === null ? (
                          <p className="text-sm text-white/60">Rozpad služeb: Neměřeno.</p>
                        ) : state.data.availabilityDiagnostics.services.length === 0 ? (
                          <p className="text-sm text-white/60">Rozpad služeb: Zatím bez dat.</p>
                        ) : state.data.availabilityDiagnostics.services.map((service) => (
                          <div key={service.service} className="rounded-lg border border-white/8 bg-black/18 px-3 py-2">
                            <p className="text-xs font-medium text-white/70">{service.service}</p>
                            <p className="mt-1 text-xs text-white/50">
                              Události: nabídnuto {formatNumber(service.offeredEvents)}, viděno {formatNumber(service.visibleEvents)}, čas vybrán {formatNumber(service.selectedTimeEvents)}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                    <p className="text-xs leading-5 text-white/50">Souhrny jsou počty návštěv s událostí; procenta vycházejí z průniku návštěv. Rozpad služeb uvádí počty událostí, které se mohou opakovat v jedné návštěvě.</p>
                </div>
              </div>
            </details>
          </div>
        )
      ) : null}
    </section>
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
