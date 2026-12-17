// An observed, visit-level sequence, not a reconstruction of booking transactions.
export const BOOKING_SEQUENCE_STAGES = ["opened", "service", "time", "contact", "submitted", "created"] as const;
type Stage = (typeof BOOKING_SEQUENCE_STAGES)[number];
export type BookingSequence = {
  candidateVisits: number;
  invalidVisits: number;
  unlinkedVisits: number;
  prefilledVisits: number;
  steps: Record<Stage, number>;
};
type Row = Record<string, unknown>;
type StepEvent = { stage: 1 | 2 | 3 | 4 | 5; service: string | null; prefilled: boolean; slot: string | null };
type PageState = { id: string; step: number; service: string | null; slot: string | null };
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function positiveInteger(value: unknown): number | null {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number > 0 ? number : null;
}

function pageId(row: Row): string | null {
  return typeof row.idpageview === "string" && row.idpageview.length > 0 ? row.idpageview : null;
}

function isBookingPage(row: Row): boolean {
  if (row.type !== "action" || typeof row.url !== "string") return false;
  try {
    const url = new URL(row.url);
    return (url.origin === "https://ppstudio.cz" || url.origin === "https://www.ppstudio.cz")
      && (url.pathname === "/rezervace" || url.pathname === "/rezervace/");
  } catch { return false; }
}

function eventAction(row: Row): string | null {
  return row.type === "event" && row.eventCategory === "Rezervace" && typeof row.eventAction === "string"
    ? row.eventAction.replace(/^Rezervace \/ /, "") : null;
}

function stepEvent(row: Row): StepEvent | null {
  const action = eventAction(row);
  const name = typeof row.eventName === "string" ? row.eventName : "";
  if (action === "Služba vybrána" || action === "Služba změněna" || action === "Služba předvyplněna") {
    const match = name.match(/^([a-z0-9]+(?:-[a-z0-9]+)*)(?: \| (předvybraná|ruční))?$/);
    return { stage: 1, service: match?.[1] ?? null, prefilled: action === "Služba předvyplněna" || match?.[2] === "předvybraná", slot: null };
  }
  if (action === "Čas vybrán") {
    const match = name.match(/^\d{4}-\d{2}-\d{2} \| \d{2}:\d{2}–\d{2}:\d{2} \| ([a-z0-9]+(?:-[a-z0-9]+)*)(?: \| \d+min)?$/);
    return { stage: 2, service: match?.[1] ?? null, prefilled: false, slot: match ? name : null };
  }
  const stage = action === "Kontakt zahájen" ? 3 : action === "Odeslána rezervace" ? 4 : action === "Vytvořena" ? 5 : null;
  return stage === null ? null : { stage, service: slugPattern.test(name) ? name : null, prefilled: false, slot: null };
}

// Validate order rather than sorting it: ties retain Matomo's recorded list order.
// A gap or duplicate pageview position indicates potentially truncated action details.
// Passing these checks cannot establish event completeness (e.g. a missing final
// event is undetectable). The result contains observed counts, never transition rates.
function validActionOrder(actions: readonly Row[]): boolean {
  let lastTimestamp = 0;
  let position = 0;
  const ids = new Set<string>();
  for (const action of actions) {
    const timestamp = positiveInteger(action.timestamp);
    if (timestamp === null || timestamp < lastTimestamp) return false;
    lastTimestamp = timestamp;
    if (action.type !== "action") continue;
    const id = pageId(action);
    if (positiveInteger(action.pageviewPosition) !== ++position || id === null || ids.has(id)) return false;
    ids.add(id);
  }
  return true;
}

export function summarizeBookingSequence(visits: readonly { actionDetails: readonly Row[] }[]): BookingSequence {
  const result: BookingSequence = {
    candidateVisits: 0, invalidVisits: 0, unlinkedVisits: 0, prefilledVisits: 0,
    steps: { opened: 0, service: 0, time: 0, contact: 0, submitted: 0, created: 0 },
  };
  for (const { actionDetails: actions } of visits) {
    if (!actions.some(action => isBookingPage(action) || stepEvent(action) !== null || eventAction(action) === "Rezervace zahájena")) continue;
    result.candidateVisits++;
    if (!validActionOrder(actions)) {
      result.invalidVisits++;
      continue;
    }
    const pages = new Map<number, PageState>();
    let highest = -1;
    let unlinked = false;
    let prefilled = false;
    for (const action of actions) {
      const position = positiveInteger(action.pageviewPosition);
      if (isBookingPage(action)) {
        const id = pageId(action);
        if (position !== null && id !== null) pages.set(position, { id, step: 0, service: null, slot: null });
        highest = Math.max(highest, 0);
        continue;
      }
      const event = stepEvent(action);
      if (event === null && eventAction(action) !== "Rezervace zahájena") continue;
      const state = position === null ? undefined : pages.get(position);
      if (!state || pageId(action) !== state.id) {
        unlinked = true;
        continue;
      }
      if (event === null) continue;
      if (event.service === null) {
        unlinked = true;
        continue;
      }
      if (event.stage === 1) {
        // A new explicit selection restarts the dependent steps. A repeated
        // prefill of the same service does not erase observed progress.
        if (state.service !== event.service || !event.prefilled) {
          state.service = event.service;
          state.step = 1;
          state.slot = null;
        }
        prefilled ||= event.prefilled;
      } else if (state.service !== event.service || state.step < event.stage - 1) {
        unlinked = true;
        continue;
      } else if (event.stage === 2 && state.slot !== event.slot) {
        // A different slot requires a new observed contact/submission path.
        state.step = 2;
        state.slot = event.slot;
      } else {
        state.step = Math.max(state.step, event.stage);
      }
      highest = Math.max(highest, state.step);
    }
    if (unlinked) result.unlinkedVisits++;
    if (prefilled) result.prefilledVisits++;
    for (const [index, stage] of BOOKING_SEQUENCE_STAGES.entries()) {
      if (index <= highest) result.steps[stage]++;
    }
  }
  return result;
}

export function isBookingSequence(value: unknown): value is BookingSequence {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (!record(value) || !record(value.steps)) return false;
  const { candidateVisits, invalidVisits, unlinkedVisits, prefilledVisits, steps } = value;
  if (!count(candidateVisits) || !count(invalidVisits) || !count(unlinkedVisits) || !count(prefilledVisits)) return false;
  if (invalidVisits + unlinkedVisits > candidateVisits) return false;
  const ordered = BOOKING_SEQUENCE_STAGES.map(stage => steps[stage]);
  if (!ordered.every(count)) return false;
  return ordered[0] <= candidateVisits - invalidVisits && prefilledVisits <= ordered[1]
    && ordered.every((n, i) => i === 0 || n <= ordered[i - 1]);
}
