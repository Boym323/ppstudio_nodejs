"use client";

import { getSafeErrorLogFields } from "@/lib/logging/safe-error";
import { isSafeAnalyticsContext } from "./tracking-boundary";

export type MatomoEventValue = number | undefined;

export type BookingEventAction =
  | "Rezervace zahájena"
  | "Služba vybrána"
  | "Služba předvyplněna"
  | "Datum vybráno"
  | "Počet nabídnutých časů"
  | "Nabídka časů zobrazena"
  | "Čas vybrán"
  | "Doporučené termíny zobrazeny"
  | "Služba bez volných termínů"
  | "Doporučený termín vybrán"
  | "Kontaktní krok dosažen"
  | "Vyplňování kontaktu zahájeno"
  | "Kontaktní údaje platné"
  | "Kontaktní pole zahájeno"
  | "Souhrn otevřen tlačítkem"
  | "Odeslána rezervace"
  | "Vytvořena"
  | "Neúspěšná rezervace"
  | "Služba změněna"
  | "Čas změněn";

declare global {
  interface Window {
    _paq?: Array<unknown[]>;
    __matomoTrackerConfigured?: boolean;
    __matomoTrackedPath?: string;
    __matomoLastPageviewPath?: string;
    __matomoVoucherPath?: "/vouchery/overeni" | "/rezervace";
    __matomoVoucherResultPending?: boolean;
    __matomoVoucherVisitorId?: string;
  }
}

const sensitivePathValuePattern =
  /(@|(?:\+?\d[\s().-]*){9,}|token|jmeno|poznám|poznam|\/rezervace\/(?:sprava|storno|akce)\/)/i;
const sensitiveEventLabelPattern =
  /(@|(?:\+?\d[\s().-]*){9,}|token|jmeno|poznám|poznam|\/rezervace\/(?:sprava|storno|akce)\/)/i;

type SearchParamsLike = {
  size: number;
  forEach(callback: (value: string, key: string) => void): void;
};

const pageLabels: ReadonlyMap<string, string> = new Map([
  ["/", "homepage"],
  ["/cenik", "cenik"],
  ["/sluzby", "sluzby"],
  ["/sluzby/[slug]", "service_detail"],
  ["/kontakt", "kontakt"],
  ["/studio", "studio"],
  ["/o-salonu", "studio"],
  ["/o-mne", "o-mne"],
  ["/faq", "faq"],
  ["/vouchery", "voucher"],
  ["/vouchery/overeni", "voucher"],
  ["/rezervace", "rezervace"],
  ["/gdpr", "gdpr"],
  ["/storno-podminky", "storno-podminky"],
  ["/obchodni-podminky", "obchodni-podminky"],
]);

export function getMatomoPageLabel(pathname: string | null) {
  return pageLabels.get(getSafeMatomoPathname(pathname ?? "/")) ?? "other";
}

function getSafeMatomoPathname(pathname: string) {
  const path = pathname.replace(/\/$/, "") || "/";
  if (pageLabels.has(path)) return path;
  if (path.startsWith("/sluzby/")) return "/sluzby/[slug]";
  if (path.startsWith("/rezervace/storno/")) return "/rezervace/storno/[token]";
  if (path.startsWith("/rezervace/sprava/")) return "/rezervace/sprava/[token]";
  if (path.startsWith("/rezervace/akce/")) return "/rezervace/akce/[intent]/[token]";
  return "/ostatni";
}

export function isMatomoConfigured() {
  return (
    process.env.NEXT_PUBLIC_MATOMO_ENABLED === "true" &&
    Boolean(process.env.NEXT_PUBLIC_MATOMO_URL) &&
    Boolean(process.env.NEXT_PUBLIC_MATOMO_SITE_ID)
  );
}

export function normalizeMatomoUrl(url: string) {
  return url.endsWith("/") ? url : `${url}/`;
}

export function markMatomoTrackingState(path: string) {
  if (typeof window === "undefined") {
    return;
  }

  window.__matomoTrackerConfigured = true;
  window.__matomoTrackedPath = path;
}

/**
 * Rezervuje pageview pro aktuální navigaci. Netrackovaná navigace ruší
 * deduplikaci předchozí tracked cesty, aby návrat na ni vytvořil nový pageview.
 */
export function claimMatomoPageview(path: string, shouldTrackPageview: boolean) {
  if (typeof window === "undefined") {
    return false;
  }

  if (!shouldTrackPageview) {
    window.__matomoLastPageviewPath = undefined;
    return false;
  }

  if (window.__matomoLastPageviewPath === path) {
    return false;
  }

  window.__matomoLastPageviewPath = path;
  return true;
}

export function shouldTrackMatomoPath(pathname: string) {
  if (!isMatomoConfigured()) {
    return false;
  }

  return !(
    pathname.startsWith("/admin") ||
    pathname.startsWith("/api") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/rezervace/sprava") ||
    pathname.startsWith("/rezervace/storno") ||
    pathname.startsWith("/rezervace/akce") ||
    pathname.includes("/preview") ||
    pathname.includes("/nahled") ||
    pathname.includes("/lock") ||
    pathname.includes("/zamk")
  );
}

export function shouldInitializeMatomo(pathname: string) {
  if (!isMatomoConfigured()) {
    return false;
  }

  return !(
    pathname.startsWith("/admin") ||
    pathname.startsWith("/api") ||
    pathname.startsWith("/_next") ||
    pathname.includes("/preview") ||
    pathname.includes("/nahled") ||
    pathname.includes("/lock") ||
    pathname.includes("/zamk")
  );
}

type ShouldInitializeMatomoTrackingOptions = {
  disabled?: boolean;
};

export function shouldInitializeMatomoTracking(
  pathname: string,
  options?: ShouldInitializeMatomoTrackingOptions,
  searchParams?: SearchParamsLike | null,
) {
  return !options?.disabled && shouldInitializeMatomo(pathname) && isSafeAnalyticsContext(pathname, searchParams);
}

// The shared default is strict; only Matomo opts into its own Meta identifiers.
export function buildSafeAnalyticsPath(pathname: string, searchParams?: SearchParamsLike | null) {
  return buildSafeTrackingPath(pathname, searchParams, false);
}

export function buildSafeMatomoPath(pathname: string, searchParams?: SearchParamsLike | null) {
  return buildSafeTrackingPath(pathname, searchParams, true);
}

function buildSafeTrackingPath(pathname: string, searchParams: SearchParamsLike | null | undefined, allowMatomoMetaIds: boolean) {
  if (pathname === "/vouchery/overeni" || pathname === "/vouchery/overeni/") return "/vouchery/overeni";
  if (pathname.startsWith("/rezervace/sprava/")) return "/rezervace/sprava/[token]";
  if (pathname.startsWith("/rezervace/storno/")) return "/rezervace/storno/[token]";
  if (pathname.startsWith("/rezervace/akce/")) return "/rezervace/akce/[intent]/[token]";
  if (!searchParams || searchParams.size === 0) return pathname;

  const safeSearchParams = new URLSearchParams();
  const sensitiveKeys = /^(?:code|voucher)$|token|email|e-mail|mail|phone|telefon|tel|name|jmeno|client|note|poznam/i;

  // Meta entity IDs are not visitor/click IDs. Permit only the documented
  // paid-social fields, currently observed Meta ID format, and matching macros.
  // Never weaken the general numeric/PII filter or the sensitive workflow boundary.
  const metaIdMacros = new Map([
    ["mtm_cid", "{{campaign.id}}"],
    ["mtm_adset", "{{adset.id}}"],
    ["mtm_ad", "{{ad.id}}"],
  ]);
  let paidSocial = false;
  let mediumCount = 0;
  const metaKeyCounts = new Map<string, number>();
  searchParams.forEach((value, key) => {
    if (key === "mtm_medium") { mediumCount++; paidSocial = value === "paid_social"; }
    if (metaIdMacros.has(key)) metaKeyCounts.set(key, (metaKeyCounts.get(key) ?? 0) + 1);
  });

  searchParams.forEach((value, key) => {
    if (sensitiveKeys.test(key)) return;
    const macro = metaIdMacros.get(key);
    if (macro !== undefined) {
      if (allowMatomoMetaIds && paidSocial && mediumCount === 1 && metaKeyCounts.get(key) === 1 &&
          (/^120[0-9]{15}$/.test(value) || value === macro)) safeSearchParams.set(key, value);
      return;
    }
    if (sensitivePathValuePattern.test(value)) return;
    safeSearchParams.set(key, value);
  });

  const queryString = safeSearchParams.toString();
  return queryString ? `${pathname}?${queryString}` : pathname;
}

function isSafeEventLabel(value: string) {
  return !sensitiveEventLabelPattern.test(value);
}

export function buildSafeMatomoReferrer(referrer: string) {
  if (!referrer) return "";
  try {
    const url = new URL(referrer);
    return url.protocol === "https:" || url.protocol === "http:" ? `${url.origin}/` : "";
  } catch {
    return "";
  }
}

export function ensureMatomoTrackingPath(path: string, options?: { trackPageView?: boolean }) {
  if (typeof window === "undefined" || !isMatomoConfigured()) {
    return;
  }

  const queue = window._paq ?? [];

  if (!window._paq) {
    window._paq = queue;
  }

  try {
    if (!window.__matomoTrackerConfigured) {
      const trackerUrl = normalizeMatomoUrl(process.env.NEXT_PUBLIC_MATOMO_URL ?? "");
      queue.push(["setTrackerUrl", `${trackerUrl}matomo.php`]);
      queue.push(["setSiteId", process.env.NEXT_PUBLIC_MATOMO_SITE_ID ?? ""]);
      queue.push(["setReferrerUrl", buildSafeMatomoReferrer(window.document.referrer)]);
      queue.push(["enableHeartBeatTimer", 15]);
      queue.push(["enableLinkTracking"]);
    }

    if (options?.trackPageView || window.__matomoTrackedPath !== path) {
      queue.push(["setCustomUrl", path]);
    }

    markMatomoTrackingState(path);

    if (options?.trackPageView) {
      queue.push(["setDocumentTitle", document.title]);
      queue.push(["trackPageView"]);
    }
  } catch (error) {
    if (process.env.NODE_ENV === "development") {
      console.warn("Matomo path bootstrap failed.", getSafeErrorLogFields(error));
    }
  }
}

export function trackMatomoEvent(
  category: string,
  action: string,
  name?: string,
  value?: MatomoEventValue,
) {
  if (typeof window === "undefined" || !isMatomoConfigured() || !window._paq) {
    return;
  }

  if (!isSafeEventLabel(category) || !isSafeEventLabel(action) || (name && !isSafeEventLabel(name))) {
    if (process.env.NODE_ENV === "development") {
      console.warn("Matomo event skipped because it looked sensitive.");
    }
    return;
  }

  try {
    const eventPayload: unknown[] = ["trackEvent", category, action];

    if (name !== undefined) {
      eventPayload.push(name);
    }

    if (value !== undefined && Number.isFinite(value)) {
      eventPayload.push(value);
    }

    window._paq.push(eventPayload);
  } catch (error) {
    if (process.env.NODE_ENV === "development") {
      console.warn("Matomo event failed.", getSafeErrorLogFields(error));
    }
  }
}

type VoucherAction = "Ověření zahájeno" | "Ověření úspěšné" | "Ověření neúspěšné";

let voucherTrackingQueue: Promise<void> = Promise.resolve();
let fallbackVoucherVisitorId: string | undefined;

function isMatomoVisitorId(value: string | null | undefined): value is string {
  return Boolean(value && /^[a-f0-9]{16}$/i.test(value));
}

function isMatomoTrackingOptedOut() {
  return (window.document.cookie ?? "").split(";").some((cookie) => cookie.trim().startsWith("mtm_consent_removed="));
}

function createMatomoVisitorId() {
  const bytes = new Uint8Array(8);
  if (window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function getVoucherVisitorId() {
  if (window.__matomoVoucherVisitorId) return window.__matomoVoucherVisitorId;

  const siteId = process.env.NEXT_PUBLIC_MATOMO_SITE_ID ?? "";
  const cookiePrefix = `_pk_id.${siteId}.`;
  const visitorCookie = (window.document.cookie ?? "").split(";").map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(cookiePrefix));
  const cookieValue = visitorCookie?.slice(visitorCookie.indexOf("=") + 1);
  let existingVisitorId: string | undefined;
  try {
    existingVisitorId = cookieValue ? decodeURIComponent(cookieValue).split(".", 1)[0] : undefined;
  } catch {
    existingVisitorId = undefined;
  }
  if (isMatomoVisitorId(existingVisitorId)) {
    window.__matomoVoucherVisitorId = existingVisitorId;
    return existingVisitorId;
  }

  const storageKey = `ppstudio-matomo-visitor-${siteId}`;
  try {
    const storedVisitorId = window.sessionStorage.getItem(storageKey);
    if (isMatomoVisitorId(storedVisitorId)) {
      window.__matomoVoucherVisitorId = storedVisitorId;
      return storedVisitorId;
    }
  } catch {
    if (isMatomoVisitorId(fallbackVoucherVisitorId)) {
      window.__matomoVoucherVisitorId = fallbackVoucherVisitorId;
      return fallbackVoucherVisitorId;
    }
  }

  const visitorId = createMatomoVisitorId();
  window.__matomoVoucherVisitorId = visitorId;
  fallbackVoucherVisitorId = visitorId;
  try {
    window.sessionStorage.setItem(storageKey, visitorId);
  } catch {
    // The in-memory ID still groups requests made during this document lifetime.
  }
  return visitorId;
}

// Citlivý dokument nesmí načíst SDK. Tracking API dostane pouze pevné hodnoty,
// bez přístupu k URL dokumentu, jeho titulku ani referreru. Visitor ID se
// převezme jen z existujícího Matomo cookie, případně z tab-session storage.
function sendVoucherTracking(action?: VoucherAction | "Otevření přes QR") {
  const path = window.__matomoVoucherPath;
  if (!path || !isMatomoConfigured() || isMatomoTrackingOptedOut()) return;

  const body = new URLSearchParams({
    idsite: process.env.NEXT_PUBLIC_MATOMO_SITE_ID ?? "",
    rec: "1",
    _id: getVoucherVisitorId(),
    url: window.location.origin + path,
  });
  if (action) {
    body.set("ca", "1");
    body.set("e_c", "Voucher");
    body.set("e_a", action);
    if (action !== "Otevření přes QR") {
      body.set("e_n", path === "/rezervace" ? "Rezervační formulář" : "Veřejná stránka");
    }
  } else {
    body.set("action_name", "Ověření dárkového poukazu");
  }

  const endpoint = normalizeMatomoUrl(process.env.NEXT_PUBLIC_MATOMO_URL ?? "") + "matomo.php";
  voucherTrackingQueue = voucherTrackingQueue.then(async () => {
    try {
      await fetch(endpoint, {
        method: "POST",
        body,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        keepalive: true,
        mode: "no-cors",
      });
    } catch {
      // Výpadek analytiky nesmí ovlivnit ověření ani vyvolat opakované odeslání.
    }
  });
}

export function initializeVoucherTracking(pathname: string, searchParams: URLSearchParams, disabled: boolean) {
  window.__matomoVoucherPath = undefined;
  if (disabled || !isMatomoConfigured()) return;

  const path = pathname.replace(/\/$/, "");
  if (path === "/rezervace" && searchParams.has("voucher")) {
    window.__matomoVoucherPath = path;
    return;
  }
  if (path !== "/vouchery/overeni") return;

  window.__matomoVoucherPath = path;
  const manualSubmission = searchParams.get("tracking_source") === "manual";
  if (!manualSubmission) {
    if (!claimMatomoPageview(path, true)) return;
    sendVoucherTracking();
  }
  if (searchParams.has("code") && !manualSubmission) {
    sendVoucherTracking("Otevření přes QR");
  }
  window.__matomoVoucherResultPending = Boolean(searchParams.get("code")?.trim());
  if (window.__matomoVoucherResultPending) sendVoucherTracking("Ověření zahájeno");
}

export function trackPublicVoucherResult(ok: boolean) {
  if (window.__matomoVoucherPath !== "/vouchery/overeni" || !window.__matomoVoucherResultPending) return;
  window.__matomoVoucherResultPending = false;
  sendVoucherTracking(ok ? "Ověření úspěšné" : "Ověření neúspěšné");
}

export function trackBookingVoucherVerification(action: VoucherAction) {
  if (typeof window === "undefined") return;
  if (window.__matomoVoucherPath === "/rezervace") {
    sendVoucherTracking(action);
  } else {
    trackMatomoEvent("Voucher", action, "Rezervační formulář");
  }
}

/**
 * Jediná česká taxonomie veřejného rezervačního funnelu. Název události je vždy
 * technický slug služby nebo bezpečný kontext kroku; nikdy osobní údaje.
 */
export function trackBookingEvent(
  action: BookingEventAction,
  name?: string,
  value?: MatomoEventValue,
) {
  trackMatomoEvent("Rezervace", action, name, value);
}

export function trackReservationCtaClick(location: string, page: string, detail?: string) {
  trackMatomoEvent("CTA", "Rezervace klik", [page, location, detail].filter(Boolean).join(" | "));
}

export function trackServiceDetailClick(location: string, page: string, service: string) {
  trackMatomoEvent("CTA", "Detail služby klik", [page, location, service].join(" | "));
}

export function trackContactCtaClick(type: "phone" | "email" | "instagram" | "contact form" | "map", location: string) {
  trackMatomoEvent("CTA", "Kontakt klik", `${type} ${location}`);
}
