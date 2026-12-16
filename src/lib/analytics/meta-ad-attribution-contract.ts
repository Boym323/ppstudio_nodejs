export type MetaAdCounts = { visits: number; started: number; timeSelected: number; created: number };
export type MetaAdRow = { label: string; rawVisits: number; total: MetaAdCounts };
export const META_ATTRIBUTION_REASONS = {
  missing: "Chybějící reklamní ID",
  macro: "Nerozbalené makro ID",
  incomplete: "Neúplná nebo neplatná ID / medium",
  unknown: "Reklama mimo ověřený registr",
  mismatch: "Nesoulad reklamy, sestavy a kampaně",
} as const;
export type MetaAttributionReason = keyof typeof META_ATTRIBUTION_REASONS;
export type MetaAdAttribution = {
  coverage: { rawVisits: number; filteredVisits: number; assignedRaw: number; assignedFiltered: number };
  campaigns: MetaAdRow[];
  adsets: MetaAdRow[];
  ads: MetaAdRow[];
  unassigned: Array<MetaAdRow & { reason: MetaAttributionReason }>;
};
export function isMetaAdAttribution(value: unknown): value is MetaAdAttribution {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (!record(value) || !record(value.coverage)) return false;
  const { rawVisits, filteredVisits, assignedRaw, assignedFiltered } = value.coverage;
  if (!count(rawVisits) || !count(filteredVisits) || !count(assignedRaw) || !count(assignedFiltered) ||
      filteredVisits > rawVisits || assignedRaw > rawVisits || assignedFiltered > filteredVisits ||
      assignedFiltered > assignedRaw || rawVisits - assignedRaw < filteredVisits - assignedFiltered) return false;
  const row = (v: unknown): v is MetaAdRow => {
    if (!record(v) || typeof v.label !== "string" || !count(v.rawVisits) || !record(v.total)) return false;
    const { visits, started, timeSelected, created } = v.total;
    return count(visits) && count(started) && count(timeSelected) && count(created) &&
      visits <= v.rawVisits && started <= visits && timeSelected <= visits && created <= visits;
  };
  function validRows(v: unknown, raw: number, filtered: number): v is MetaAdRow[] {
    return Array.isArray(v) && v.every(row) && new Set(v.map(r => r.label)).size === v.length &&
      v.reduce((sum, r) => sum + r.rawVisits, 0) === raw && v.reduce((sum, r) => sum + r.total.visits, 0) === filtered;
  }
  if (!validRows(value.campaigns, assignedRaw, assignedFiltered) ||
      !validRows(value.adsets, assignedRaw, assignedFiltered) ||
      !validRows(value.ads, assignedRaw, assignedFiltered) ||
      !validRows(value.unassigned, rawVisits - assignedRaw, filteredVisits - assignedFiltered)) return false;
  const unassigned = value.unassigned;
  if (!unassigned.every(r => {
    const reason = (r as Record<string, unknown>).reason;
    return typeof reason === "string" && Object.prototype.hasOwnProperty.call(META_ATTRIBUTION_REASONS, reason)
      && r.label === META_ATTRIBUTION_REASONS[reason as MetaAttributionReason];
  })) return false;
  for (const key of ["started", "timeSelected", "created"] as const) {
    const total = (rows: MetaAdRow[]) => rows.reduce((sum, r) => sum + r.total[key], 0);
    if (total(value.campaigns) !== total(value.adsets) || total(value.campaigns) !== total(value.ads)) return false;
  }
  return true;
}
