"use client";

import Script from "next/script";
import { usePathname, useSearchParams } from "next/navigation";
import { useLayoutEffect } from "react";

import {
  buildSafeMatomoPath,
  claimMatomoPageview,
  ensureMatomoTrackingPath,
  initializeVoucherTracking,
  trackPublicVoucherResult,
  isMatomoConfigured,
  normalizeMatomoUrl,
  shouldInitializeMatomoTracking,
  shouldTrackMatomoPath,
} from "./matomo";

// Výsledek a tracker se mohou hydratovat v libovolném pořadí přes hranici Suspense.
let reportMountedVoucherResult: (() => void) | undefined;

type MatomoTrackerProps = {
  disabled?: boolean;
};

export function MatomoTracker({ disabled = false }: MatomoTrackerProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const matomoUrl = process.env.NEXT_PUBLIC_MATOMO_URL;
  const shouldInitialize = isMatomoConfigured() && shouldInitializeMatomoTracking(pathname, { disabled }, searchParams);
  const shouldTrackPageview = shouldTrackMatomoPath(pathname);

  useLayoutEffect(() => {
    initializeVoucherTracking(pathname, searchParams, disabled);
    reportMountedVoucherResult?.();
    if (!shouldInitialize) return;

    const safePath = buildSafeMatomoPath(pathname, searchParams);
    ensureMatomoTrackingPath(safePath, {
      trackPageView: claimMatomoPageview(safePath, shouldTrackPageview),
    });
  }, [pathname, searchParams, disabled, shouldInitialize, shouldTrackPageview]);

  if (!shouldInitialize || !matomoUrl) return null;

  return (
    <Script id="matomo-script" src={`${normalizeMatomoUrl(matomoUrl)}matomo.js`} strategy="afterInteractive" />
  );
}

export function PublicVoucherResultTracker({ ok }: { ok: boolean }) {
  useLayoutEffect(() => {
    const report = () => trackPublicVoucherResult(ok);
    reportMountedVoucherResult = report;
    report();
    return () => {
      if (reportMountedVoucherResult === report) reportMountedVoucherResult = undefined;
    };
  }, [ok]);
  return null;
}
