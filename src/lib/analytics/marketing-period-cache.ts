import type { MarketingPeriodReport } from "./marketing-period";

// A small process-local cache isolates historical reporting from Next's daily
// dashboard cache. Incomplete results are returned but never stored.
export function createMarketingPeriodCache({
  ttlMs = 300_000,
  maxEntries = 8,
  now = Date.now,
}: { ttlMs?: number; maxEntries?: number; now?: () => number } = {}) {
  const complete = new Map<string, { report: MarketingPeriodReport; expiresAt: number }>();
  const pending = new Map<string, Promise<MarketingPeriodReport>>();

  function get(key: string, load: () => Promise<MarketingPeriodReport>): Promise<MarketingPeriodReport> {
    const cached = complete.get(key);
    if (cached && cached.expiresAt > now()) return Promise.resolve(cached.report);
    const existing = pending.get(key);
    if (existing) return existing;
    const task = Promise.resolve().then(load).then(report => {
      if (report.status === "ok") {
        complete.delete(key);
        complete.set(key, { report, expiresAt: now() + ttlMs });
        while (complete.size > maxEntries) {
          const oldest = complete.keys().next();
          if (oldest.done) break;
          complete.delete(oldest.value);
        }
      }
      return report;
    }).finally(() => {
      pending.delete(key);
    });
    pending.set(key, task);
    return task;
  }

  return { get };
}
