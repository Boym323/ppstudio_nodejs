"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";

import { releaseStuckEmailLogAction, retryEmailLogAction } from "../actions/email-log-actions";
import { type AdminLogItem, type AdminLogsData, type AdminLogView } from "../lib/data/email-logs";
import { buildAdminLogsSearchParams, type AdminLogUrlChanges } from "../lib/admin-logs-url";
import { AdminPageShell } from "./admin-page-shell";
import * as Sheet from "@/components/ui/sheet";

const views: Array<{ value: AdminLogView; label: string; hint: string; ownerOnly?: boolean }> = [
  { value: "attention", label: "K vyřešení", hint: "Co vyžaduje zásah" },
  { value: "events", label: "Historie změn", hint: "Provozní historie" },
  { value: "emails", label: "E-maily", hint: "Doručování a fronta" },
  { value: "system", label: "Technické", hint: "Bezpečnost a systém", ownerOnly: true },
];

const severityLabel = { info: "Informace", success: "V pořádku", warning: "Varování", error: "Chyba" } as const;
const sourceLabels: Record<AdminLogItem["sourceType"], string> = {
  booking: "Rezervace",
  voucher: "Voucher",
  service: "Služba",
  availability: "Termíny",
  settings: "Nastavení",
  email: "E-mail",
  admin: "Přístupy",
  submission: "Systém",
  security: "Bezpečnost",
};
const severityClasses = {
  info: "border-sky-300/25 bg-sky-400/10 text-sky-100",
  success: "border-emerald-300/25 bg-emerald-400/10 text-emerald-100",
  warning: "border-amber-300/30 bg-amber-400/10 text-amber-100",
  error: "border-rose-300/30 bg-rose-400/10 text-rose-100",
} as const;
const severityDotClasses = {
  info: "bg-sky-300",
  success: "bg-emerald-300",
  warning: "bg-amber-300",
  error: "bg-rose-300",
} as const;

const pragueClock = new Intl.DateTimeFormat("cs-CZ", { timeZone: "Europe/Prague", hour: "2-digit", minute: "2-digit", hour12: false });

const pragueDateTime = new Intl.DateTimeFormat("cs-CZ", {
  timeZone: "Europe/Prague",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatLogTime(occurredAt: string, clockOnly = false) {
  const date = new Date(occurredAt);
  return Number.isNaN(date.getTime()) ? "—" : (clockOnly ? pragueClock : pragueDateTime).format(date);
}

function hrefWith(data: AdminLogsData, changes: AdminLogUrlChanges) {
  return `?${buildAdminLogsSearchParams(data.view, data.filters, changes)}`;
}

function SeverityPill({ severity }: { severity: AdminLogItem["severity"] }) {
  return <span className={`inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${severityClasses[severity]}`}><span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${severityDotClasses[severity]}`} />{severityLabel[severity]}</span>;
}

function SourceLabel({ source }: { source: AdminLogItem["sourceType"] }) {
  return <span className="inline-flex shrink-0 rounded-md border border-white/10 bg-white/[.045] px-2 py-0.5 text-[11px] font-medium text-white/60">{sourceLabels[source]}</span>;
}

function ActionButton({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return <button disabled={pending} className="min-h-11 rounded-full border border-[var(--color-accent)]/40 bg-[rgba(190,160,120,.1)] px-3 text-sm font-medium text-[var(--color-accent-soft)] disabled:opacity-50">{pending ? "Zpracovávám…" : children}</button>;
}

function Action({ item }: { item: AdminLogItem }) {
  if (item.primaryAction === "retry" && item.emailLogId) return <form action={retryEmailLogAction}><input type="hidden" name="emailLogId" value={item.emailLogId} /><ActionButton>Zopakovat odeslání</ActionButton></form>;
  if (item.primaryAction === "release" && item.emailLogId) return <form action={releaseStuckEmailLogAction}><input type="hidden" name="emailLogId" value={item.emailLogId} /><ActionButton>Obnovit zpracování</ActionButton></form>;
  const href = item.primaryAction === "detail" && item.emailLogId ? `/admin/email-logy/${item.emailLogId}` : item.entityHref;
  const label = item.primaryAction === "detail" ? "Detail e-mailu" : item.sourceType === "booking" ? "Otevřít rezervaci" : item.sourceType === "voucher" ? "Otevřít voucher" : "Otevřít detail";
  return href ? <Link className="inline-flex min-h-11 items-center text-sm text-[var(--color-accent-soft)] underline underline-offset-4" href={href}>{label}</Link> : null;
}

function FilterFields({ data, dates = true }: { data: AdminLogsData; dates?: boolean }) {
  const controlClass = "min-h-11 rounded-xl border border-white/10 bg-black/25 px-3 text-sm text-white";
  return <>
    <select name="severity" aria-label="Závažnost" defaultValue={data.filters.severity} className={controlClass}><option value="all">{data.view === "system" ? "Běžný přehled" : "Všechny stavy"}</option><option value="info">Informace</option><option value="success">{data.view === "system" ? "Úspěšné" : "V pořádku"}</option><option value="warning">Varování</option><option value="error">Chyba</option></select>
    {data.view === "attention" ? <input type="hidden" name="source" value={data.filters.source} /> : null}
    {data.view === "events" ? <select name="source" aria-label="Zdroj" defaultValue={data.filters.source} className={controlClass}><option value="all">Všechny zdroje</option><option value="booking">Rezervace</option><option value="voucher">Voucher</option><option value="service">Služby</option>{data.area === "owner" ? <option value="settings">Nastavení</option> : null}<option value="availability">Dostupnost</option></select> : null}
    {data.view === "system" ? <select name="source" aria-label="Zdroj" defaultValue={data.filters.source} className={controlClass}><option value="all">Všechny zdroje</option><option value="admin">Admin účty</option><option value="security">Bezpečnostní události</option><option value="submission">Systémové zápisy</option></select> : null}
    {data.view === "emails" ? <select name="emailType" aria-label="Typ e-mailu" defaultValue={data.filters.emailType} className={controlClass}><option value="all">Všechny typy</option><option value="BOOKING_CREATED">Notifikace nové rezervace</option><option value="BOOKING_RECEIVED">Přijetí rezervace</option><option value="BOOKING_CONFIRMED">Potvrzení rezervace</option><option value="BOOKING_CANCELLED">Zrušení rezervace</option><option value="BOOKING_RESCHEDULED">Přesun rezervace</option><option value="BOOKING_REMINDER">Připomínka termínu</option><option value="VOUCHER_SENT">Voucher</option><option value="GENERIC">Ostatní</option></select> : null}
    {dates ? <><input type="date" name="dateFrom" defaultValue={data.filters.dateFrom} aria-label="Od" className={`${controlClass} [color-scheme:dark]`} />
    <input type="date" name="dateTo" defaultValue={data.filters.dateTo} aria-label="Do" className={`${controlClass} [color-scheme:dark]`} /></> : null}
  </>;
}

function LogsFiltersDialog({ data }: { data: AdminLogsData }) {
  return <Sheet.Content asChild className="md:hidden"><form method="get" className="scroll-pb-28"><input type="hidden" name="view" value={data.view} /><input type="hidden" name="query" value={data.filters.query} /><Sheet.Description className="sr-only">Upřesnění filtrů provozních logů.</Sheet.Description><div className="flex items-center justify-between"><div><p className="text-[10px] uppercase tracking-[.2em] text-[var(--color-accent-soft)]">Upřesnit přehled</p><Sheet.Title className="mt-1 text-xl">Filtry událostí</Sheet.Title></div><Sheet.Close asChild><button type="button" className="min-h-11 px-3 text-white/72">Zavřít</button></Sheet.Close></div><div className="mt-4 grid gap-3"><FilterFields data={data} /></div><div className="sticky bottom-0 mt-5 flex gap-2 border-t border-white/10 bg-[#111015]/96 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3"><Link href={`?view=${data.view}`} className="inline-flex min-h-11 items-center px-3 text-sm text-white/72 underline">Vymazat</Link><button className="min-h-11 flex-1 rounded-full bg-[var(--color-accent)] px-4 font-semibold text-[var(--color-accent-contrast)]">Použít filtry</button></div></form></Sheet.Content>;
}

function formatLogRecordCount(count: number) {
  const noun = count === 1 ? "záznam" : count >= 2 && count <= 4 ? "záznamy" : "záznamů";
  return `${count.toLocaleString("cs-CZ")} ${noun}`;
}

function hasActiveFilters(data: AdminLogsData) {
  return data.filters.query.length > 0 || data.filters.severity !== "all" || data.filters.source !== "all" || data.filters.emailType !== "all" || data.filters.dateFrom.length > 0 || data.filters.dateTo.length > 0;
}

function LogsToolbar({ data }: { data: AdminLogsData }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(min-width: 768px)");
    const closeOnTablet = () => { if (mediaQuery.matches) setOpen(false); };
    mediaQuery.addEventListener("change", closeOnTablet);
    return () => mediaQuery.removeEventListener("change", closeOnTablet);
  }, []);
  const activeFilters = hasActiveFilters(data);
  const advancedFiltersActive = data.filters.severity !== "all" || data.filters.source !== "all" || data.filters.emailType !== "all";
  const searchPlaceholder = data.view === "events"
    ? "Hledat rezervaci, voucher nebo službu…"
    : data.view === "emails"
      ? "Hledat e-mail, předmět nebo rezervaci…"
      : data.view === "system"
        ? "Hledat účet, kód voucheru nebo událost…"
        : "Hledat e-mail nebo kritickou chybu…";
  const mobilePreservedFilters = [...buildAdminLogsSearchParams(data.view, data.filters).entries()]
    .filter(([name]) => name !== "view" && name !== "query");

  return (
    <Sheet.Root open={open} onOpenChange={setOpen}>
      <form method="get" className="hidden md:block">
        <input type="hidden" name="view" value={data.view} />
        <div className="flex flex-wrap items-center gap-2">
          <input name="query" defaultValue={data.filters.query} placeholder={searchPlaceholder}
            className="min-h-11 min-w-[12rem] flex-[2_1_14rem] rounded-xl border border-white/10 bg-black/25 px-3 text-sm text-white placeholder:text-white/35" />
          <div className="flex min-w-0 flex-[2_1_20rem] flex-wrap items-center gap-2">
            <label className="flex min-w-[9rem] flex-1 items-center gap-2 text-xs text-white/65">
              Od
              <input type="date" name="dateFrom" defaultValue={data.filters.dateFrom}
                className="min-h-11 min-w-0 w-full rounded-xl border border-white/10 bg-black/25 px-2 text-sm text-white [color-scheme:dark]" />
            </label>
            <label className="flex min-w-[9rem] flex-1 items-center gap-2 text-xs text-white/65">
              Do
              <input type="date" name="dateTo" defaultValue={data.filters.dateTo}
                className="min-h-11 min-w-0 w-full rounded-xl border border-white/10 bg-black/25 px-2 text-sm text-white [color-scheme:dark]" />
            </label>
          </div>
          <details className="relative shrink-0">
            <summary className={`flex min-h-11 cursor-pointer list-none items-center rounded-full border px-3 text-sm transition hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/70 [&::-webkit-details-marker]:hidden ${advancedFiltersActive ? "border-[var(--color-accent)]/45 text-[var(--color-accent-soft)]" : "border-white/15 text-white/75"}`}>
              Další filtry{advancedFiltersActive ? " •" : ""}
            </summary>
            <div className="absolute right-0 top-full z-30 mt-2 grid min-w-[min(18rem,80vw)] gap-2 rounded-xl border border-white/15 bg-[#19171c] p-3 shadow-xl sm:min-w-[20rem]">
              <p className="text-xs font-medium text-white/65">Upřesnit výsledky</p>
              <FilterFields data={data} dates={false} />
              <button type="submit" className="min-h-11 rounded-full bg-[var(--color-accent)] px-4 text-sm font-semibold text-[var(--color-accent-contrast)]">
                Použít filtry
              </button>
            </div>
          </details>
          <button type="submit" className="min-h-11 rounded-full border border-[var(--color-accent)]/50 bg-[rgba(190,160,120,.1)] px-4 text-sm font-semibold text-[var(--color-accent-soft)]">
            Použít
          </button>
          {activeFilters ? <Link href={`?view=${data.view}`} className="inline-flex min-h-11 items-center px-2 text-sm text-white/65 underline underline-offset-4">Vymazat</Link> : null}
        </div>
      </form>
      <form method="get" className="flex gap-2 md:hidden">
        <input type="hidden" name="view" value={data.view} />
        {mobilePreservedFilters.map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
        <input name="query" defaultValue={data.filters.query} placeholder="Hledat…"
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-white/10 bg-black/25 px-3 text-sm text-white placeholder:text-white/35" />
        <Sheet.Trigger asChild>
          <button type="button" className={`min-h-11 rounded-full border px-4 text-sm ${activeFilters ? "border-[var(--color-accent)]/55 bg-[rgba(190,160,120,.15)] text-[var(--color-accent-soft)]" : "border-white/15 text-white/78"}`}>
            Filtry{activeFilters ? " •" : ""}
          </button>
        </Sheet.Trigger>
      </form>
      <LogsFiltersDialog data={data} />
    </Sheet.Root>
  );
}

function AttentionSummary({ data }: { data: AdminLogsData }) {
  const items = [
    { label: "Problémy s doručením", value: data.attention.failed },
    { label: "Čeká na další pokus", value: data.attention.retry },
    { label: "Zpracování se zdrželo", value: data.attention.stuck },
    ...(data.area === "owner" ? [{ label: "Systémové chyby", value: data.attention.critical }] : []),
  ].filter((item) => item.value > 0);
  if (!items.length) return null;
  return <div aria-label="Aktuální stav doručování" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">{items.map((item) => (
    <div key={item.label} className="flex min-h-16 items-center justify-between gap-3 rounded-xl border border-amber-300/15 bg-amber-400/[.045] px-4 py-3">
      <span className="text-sm leading-5 text-white/75">{item.label}</span>
      <strong className="text-xl font-semibold tabular-nums text-amber-100">{item.value}</strong>
    </div>
  ))}</div>;
}

function LogStatus({ item, view }: { item: AdminLogItem; view: AdminLogView }) {
  if (view === "system" && item.systemResult) {
    return <span className={`inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${severityClasses[item.systemResult.severity]}`}><span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${severityDotClasses[item.systemResult.severity]}`} />{item.systemResult.label}</span>;
  }
  if (view === "emails" && item.emailBadge) {
    return (
      <div className="flex flex-col items-start gap-1">
        <span className={`inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${severityClasses[item.emailBadge.severity]}`}>
          <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${severityDotClasses[item.emailBadge.severity]}`} />
          {item.emailBadge.label}
        </span>
        {item.emailBadge.detail ? <p className="max-w-[18rem] break-words text-xs leading-4 text-white/55">{item.emailBadge.detail}</p> : null}
      </div>
    );
  }
  const warning = item.severity === "error" || item.severity === "warning";
  return <div className="space-y-1 text-xs text-white/70">{warning ? <SeverityPill severity={item.severity} /> : (view === "events" || view === "system") ? <span className="inline-flex items-center gap-1.5 text-xs text-white/55"><span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${severityDotClasses[item.severity]}`} />{severityLabel[item.severity]}</span> : null}</div>;
}

function LogDescription({ item, view }: { item: AdminLogItem; view: AdminLogView }) {
  if (!item.description) return null;
  if (view === "events") return <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-white/70">{item.description}</p>;
  if (view === "attention" || view === "emails") return <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-white/70">{item.description}</p>;
  return <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-white/75">{item.description}</p>;
}

function TechnicalLogDetails({ item }: { item: AdminLogItem }) {
  const verification = item.voucherVerification;
  return <>
    {item.entityLabel ? <div className="text-xs text-white/55"><EntityLink item={item} /></div> : null}
    <LogDescription item={item} view="system" />
    {verification ? (
      <div className="mt-2 text-xs leading-5 text-white/70 [overflow-wrap:anywhere]">
        <p>Kód: <bdi className="whitespace-pre-wrap font-mono">{verification.code || "Prázdný kód"}</bdi></p>
        {verification.voucherId ? <p>ID: {verification.voucherId}{verification.voucherStatus && <> · {verification.voucherStatus}</>}</p> : null}
        {verification.stockItemId ? <p>ID kusu: {verification.stockItemId}{verification.stockItemStatus && <> · {verification.stockItemStatus}</>}</p> : null}
      </div>
    ) : null}
    {item.actorLabel || item.ipAddress ? (
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 break-words text-xs text-white/60">
        {item.actorLabel ? <span>{item.actorLabel}</span> : null}
        {item.ipAddress ? <span>IP: <code className="text-white/70 [overflow-wrap:anywhere]">{item.ipAddress}</code></span> : null}
      </div>
    ) : null}
    {item.technicalCode ? <p className="mt-2 text-xs leading-5 text-white/50">Kód události: <code className="[overflow-wrap:anywhere] text-white/65">{item.technicalCode}</code></p> : null}
    {item.emailAddress ? <p className="mt-2 break-all text-xs text-white/55">E-mail: <code className="text-white/70">{item.emailAddress}</code></p> : null}
  </>;
}

function EntityLink({ item }: { item: AdminLogItem }) {
  return item.entityLabel ? <p className="mt-1 break-words text-sm text-white/80">{item.entityHref ? <Link href={item.entityHref} className="underline decoration-white/30 underline-offset-4">{item.entityLabel}</Link> : item.entityLabel}</p> : null;
}

function LogCard({ item, view }: { item: AdminLogItem; view: AdminLogView }) {
  const isHistory = view === "events";
  return (
    <article className={`min-w-0 px-3 ${isHistory ? "py-2.5 sm:px-3" : "py-3 sm:px-4"} ${isHistory ? "rounded-xl border border-white/10 bg-white/[.035] transition-colors hover:border-white/20 hover:bg-white/[.055]" : "border-b border-white/8 last:border-b-0"} ${view === "attention" && item.severity === "error" ? "border-l-2 border-l-rose-400 bg-rose-400/[.035]" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {isHistory ? <SourceLabel source={item.sourceType} /> : null}
          <h3 className="min-w-0 break-words text-[15px] font-semibold leading-5 text-white">{item.title}</h3>
        </div>
        <time dateTime={item.occurredAt} className="shrink-0 text-xs font-medium tabular-nums text-white/55">{formatLogTime(item.occurredAt, isHistory)}</time>
      </div>
      {view === "system" ? <TechnicalLogDetails item={item} /> : <><EntityLink item={item} /><LogDescription item={item} view={view} /></>}
      <div className={`${isHistory ? "mt-1" : "mt-2"} flex flex-wrap items-center justify-between gap-x-3 gap-y-1`}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <LogStatus item={item} view={view} />
          {view !== "system" && item.actorLabel ? <span className="break-words text-xs text-white/55">Autor: {item.actorLabel}</span> : null}
        </div>
        <Action item={item} />
      </div>
    </article>
  );
}

const logDay = new Intl.DateTimeFormat("cs-CZ", { timeZone: "Europe/Prague", day: "numeric", month: "long", year: "numeric" });

function HistoryList({ items }: { items: AdminLogItem[] }) {
  const groups = new Map<string, AdminLogItem[]>();
  for (const item of items) {
    const date = new Date(item.occurredAt);
    const day = Number.isNaN(date.getTime()) ? "Bez data" : logDay.format(date);
    groups.set(day, [...(groups.get(day) ?? []), item]);
  }
  return (
    <div className="space-y-5">
      {[...groups].map(([day, entries]) => (
        <section key={day} aria-label={day}>
          <div className="mb-1 flex flex-wrap items-baseline gap-2">
            <h2 className="text-sm font-semibold text-white/85">{day}</h2>
            <span className="text-xs tabular-nums text-white/50">
              {entries.length} {entries.length === 1 ? "změna" : entries.length < 5 ? "změny" : "změn"} na této stránce
            </span>
          </div>
          <ol aria-label={`Události dne ${day}`} className="divide-y divide-white/10 border-y border-white/10">
            {entries.map((item) => (
              <li key={item.id} className="min-w-0 py-3">
                <article className="flex min-w-0 gap-3 sm:gap-4">
                  <time dateTime={item.occurredAt} className="w-11 shrink-0 pt-0.5 text-xs tabular-nums text-white/55">{formatLogTime(item.occurredAt, true)}</time>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <h3 className="break-words text-sm font-semibold text-white">{item.title}</h3>
                      <span className="text-xs text-white/50">{sourceLabels[item.sourceType]}</span>
                      {(item.severity === "error" || item.severity === "warning") ? <SeverityPill severity={item.severity} /> : null}
                    </div>
                    <EntityLink item={item} />
                    <LogDescription item={item} view="events" />
                    {item.actorLabel ? <p className="mt-1 text-xs text-white/50">Autor: {item.actorLabel}</p> : null}
                    {!(item.entityHref && item.entityLabel) ? <Action item={item} /> : null}
                  </div>
                </article>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

function LogTable({ data }: { data: AdminLogsData }) {
  const emails = data.view === "emails";
  const system = data.view === "system";
  return <><div className="hidden overflow-x-auto rounded-xl border border-white/8 md:block"><table className="w-full min-w-[680px] table-fixed text-left text-sm"><colgroup><col /><col className={system ? "w-[9rem]" : "w-[12rem]"} /><col className="w-[10rem]" />{!system ? <col className="w-[9rem]" /> : null}</colgroup>
    <thead className="border-b border-white/10 text-xs text-white/60"><tr><th scope="col" className="px-3 py-2 font-medium">{emails ? "Zpráva a příjemce" : "Událost a podrobnosti"}</th><th scope="col" className="px-3 py-2 font-medium">{emails ? "Doručování" : "Výsledek"}</th><th scope="col" className="px-3 py-2 font-medium">Čas</th>{!system ? <th scope="col" className="px-3 py-2"><span className="sr-only">Akce</span></th> : null}</tr></thead>
    <tbody>{data.items.map((item) => <tr key={item.id} className="border-b border-white/8 last:border-0 hover:bg-white/[.025]">
      <td className={`px-3 align-top ${system ? "py-3" : "py-2"}`}><p className="break-words font-medium text-white">{item.title}</p>{system ? <><TechnicalLogDetails item={item} />{!(item.entityHref && item.entityLabel) ? <Action item={item} /> : null}</> : <><EntityLink item={item} /><LogDescription item={item} view={data.view} />{item.actorLabel ? <p className="mt-1 text-xs text-white/55">{item.actorLabel}</p> : null}</>}</td>
      <td className="px-3 py-2 align-top"><LogStatus item={item} view={data.view} /></td>
      <td className="whitespace-nowrap px-3 py-2 align-top text-xs text-white/55"><time dateTime={item.occurredAt}>{formatLogTime(item.occurredAt)}</time></td>
      {!system ? <td className="px-3 py-2 align-top"><Action item={item} /></td> : null}
    </tr>)}</tbody>
  </table></div><div className="rounded-xl border border-white/8 md:hidden">{data.items.map((item) => <LogCard key={item.id} item={item} view={data.view} />)}</div></>;
}

export function AdminLogsPage({ data }: { data: AdminLogsData }) {
  const router = useRouter();
  const [isRefreshing, startRefresh] = useTransition();
  const isOwner = data.area === "owner";
  const currentView = views.find((view) => view.value === data.view) ?? views[1];
  const filtered = hasActiveFilters(data);
  const empty = filtered ? "Zadaným filtrům neodpovídají žádné záznamy." : data.view === "attention" ? "Vše je v pořádku. Nic nyní nevyžaduje pozornost." : data.view === "emails" ? "Zatím nejsou evidované žádné e-maily." : data.view === "system" ? "Žádné technické události k zobrazení." : "Zatím nejsou evidované žádné události.";
  const rangeStart = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  const rangeEnd = Math.min(data.page * data.pageSize, data.total);
  return <AdminPageShell eyebrow={isOwner ? "Administrace" : "Provoz salonu"} title="Události" description={currentView.hint} mobileCompactIntro denseIntro>
    <div className="min-w-0 max-w-6xl space-y-4">
      <div className="flex min-w-0 flex-col gap-2 md:flex-row md:items-end md:justify-between">
        <nav className="grid w-full grid-cols-2 gap-1 rounded-xl border border-white/10 bg-white/[.025] p-1 md:flex md:min-w-0 md:flex-1 md:gap-1 md:overflow-x-auto md:rounded-none md:border-0 md:border-b md:bg-transparent md:p-0" aria-label="Pohledy událostí">
          {views.filter((item) => !item.ownerOnly || isOwner).map((item) => (
            <Link key={item.value}
              href={hrefWith(data, { view: item.value, source: undefined, emailType: undefined, page: undefined })}
              aria-current={data.view === item.value ? "page" : undefined}
              aria-label={item.label}
              aria-describedby={item.value === "emails" && data.attention.failed > 0 ? "email-unresolved-incident-count" : undefined}
              className={`inline-flex min-h-11 min-w-0 items-center justify-center rounded-lg border px-2 text-center text-sm leading-tight transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/70 md:shrink-0 md:rounded-none md:border-0 md:border-b-2 md:px-3 ${data.view === item.value ? "border-[var(--color-accent)]/50 bg-[rgba(190,160,120,.12)] font-semibold text-[var(--color-accent-soft)] md:border-[var(--color-accent)] md:bg-transparent" : "border-transparent text-white/70 hover:bg-white/5 hover:text-white md:bg-transparent"}`}>
              {item.label}
              {item.value === "emails" && data.attention.failed > 0 ? (
                <>
                  <span aria-hidden="true" className="ml-1 inline-flex min-w-5 justify-center rounded-full border border-rose-300/30 bg-rose-400/15 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums leading-4 text-rose-100">
                    {data.attention.failed > 99 ? "99+" : data.attention.failed}
                  </span>
                  <span id="email-unresolved-incident-count" className="sr-only">
                    {data.attention.failed} nevyřešených incidentů doručení
                  </span>
                </>
              ) : null}
            </Link>
          ))}
        </nav>
        <button type="button" aria-label="Obnovit události"
          onClick={() => startRefresh(() => router.refresh())} disabled={isRefreshing}
          className="inline-flex min-h-10 shrink-0 items-center justify-center self-end rounded-full border border-white/15 px-3 text-xs font-medium text-white/75 transition hover:bg-white/5 disabled:opacity-50 md:mb-1 md:self-auto sm:text-sm">
          {isRefreshing ? "Obnovuji…" : "Obnovit"}
        </button>
      </div>
      {data.view === "attention" ? <AttentionSummary data={data} /> : null}
      <LogsToolbar key={`${data.view}:${buildAdminLogsSearchParams(data.view, data.filters)}`} data={data} />
      <section aria-label={currentView.label} className="min-w-0 space-y-3">
        <p className="text-xs tabular-nums text-white/60">{formatLogRecordCount(data.total)} · od nejnovějších{filtered ? " · filtrováno" : ""}</p>
        {data.view === "system" && data.filters.severity === "all" && (data.filters.source === "all" || data.filters.source === "submission") ? <p className="text-xs leading-5 text-white/60">Úspěšná zpracování rezervačního formuláře jsou skrytá. <Link href={hrefWith(data, { severity: "success", source: "submission", page: undefined })} className="text-[var(--color-accent-soft)] underline underline-offset-4">Zobrazit úspěšné rezervace</Link></p> : null}
        {data.items.length ? data.view === "attention" ? <div className="overflow-hidden rounded-xl border border-white/8">{data.items.map((item) => <LogCard key={item.id} item={item} view={data.view} />)}</div> : data.view === "events" ? <HistoryList items={data.items} /> : <LogTable data={data} /> : <div className={`rounded-xl px-4 py-7 text-sm ${data.view === "attention" && !filtered ? "bg-emerald-400/[.04] text-emerald-100" : "bg-white/[.025] text-white/75"}`}><p>{empty}</p>{filtered ? <Link href={`?view=${data.view}`} className="mt-2 inline-flex min-h-11 items-center underline underline-offset-4">Vymazat filtry</Link> : null}</div>}
      </section>
      {data.pageCount > 1 ? (
        <nav aria-label="Stránkování událostí" className="flex flex-wrap items-center justify-between gap-3 border-t border-white/8 pt-3 text-sm text-white/60">
          <p>{rangeStart}–{rangeEnd} z {data.total} · stránka {data.page} z {data.pageCount}</p>
          <div className="flex gap-3">
            {data.page > 1 ? <Link href={hrefWith(data, { page: String(data.page - 1) })} className="inline-flex min-h-11 items-center underline underline-offset-4">Předchozí</Link> : null}
            {data.page < data.pageCount ? <Link href={hrefWith(data, { page: String(data.page + 1) })} className="inline-flex min-h-11 items-center underline underline-offset-4">Další</Link> : null}
          </div>
        </nav>
      ) : null}
      {isOwner && data.view === "system" ? <details className="border-t border-white/8 pt-3"><summary className="min-h-11 cursor-pointer text-sm text-white/65">Technický stav e-mailové fronty</summary><p className="text-sm text-white/60">{data.workerSummary}</p></details> : null}
    </div>
  </AdminPageShell>;
}
