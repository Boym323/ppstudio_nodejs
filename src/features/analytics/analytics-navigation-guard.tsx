"use client";

import { useLayoutEffect } from "react";

import { isSafeAnalyticsContext } from "./tracking-boundary";

/**
 * Loaded third-party SDKs can watch History API calls on their own. Keep a
 * sensitive URL out of the current document so those already-loaded listeners
 * cannot observe it during App Router client navigation.
 */
export function AnalyticsNavigationGuard() {
  useLayoutEffect(() => {
    const originalPushState = window.history.pushState;
    const originalReplaceState = window.history.replaceState;

    function guardedHistoryCall(
      original: History["pushState"],
      state: unknown,
      unused: string,
      url?: string | URL | null,
    ) {
      if (url !== undefined && url !== null) {
        const target = new URL(String(url), window.location.href);
        const currentContextIsSafe = isSafeAnalyticsContext(
          window.location.pathname,
          new URLSearchParams(window.location.search),
        );
        if (
          currentContextIsSafe
          && target.origin === window.location.origin
          && !isSafeAnalyticsContext(target.pathname, target.searchParams)
        ) {
          window.location.assign(target.href);
          return;
        }
      }

      original.call(window.history, state, unused, url);
    }

    const guardedPushState: History["pushState"] = function (state, unused, url) {
      guardedHistoryCall(originalPushState, state, unused, url);
    };
    const guardedReplaceState: History["replaceState"] = function (state, unused, url) {
      guardedHistoryCall(originalReplaceState, state, unused, url);
    };
    window.history.pushState = guardedPushState;
    window.history.replaceState = guardedReplaceState;

    return () => {
      if (window.history.pushState === guardedPushState) window.history.pushState = originalPushState;
      if (window.history.replaceState === guardedReplaceState) window.history.replaceState = originalReplaceState;
    };
  }, []);

  return null;
}
