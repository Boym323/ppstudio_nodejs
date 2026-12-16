import assert from "node:assert/strict";
import test from "node:test";

import { observeTimeAvailabilityVisibility } from "./time-availability-visibility";

function createHarness({ hidden = false, covered: initiallyCovered = false } = {}) {
  let observerCallback: ((entries: Array<{ target: Element; isIntersecting: boolean; intersectionRatio: number }>) => void) | undefined;
  const observed: Element[] = [];
  let disconnected = false;
  const listeners = new Map<string, Set<EventListener>>();
  const docListeners = new Map<string, Set<EventListener>>();
  const scope = {
    innerWidth: 1000,
    innerHeight: 800,
    setTimeout,
    clearTimeout,
    addEventListener(type: string, listener: EventListener) {
      const set = listeners.get(type) ?? new Set(); set.add(listener); listeners.set(type, set);
    },
    removeEventListener(type: string, listener: EventListener) { listeners.get(type)?.delete(listener); },
    IntersectionObserver: class {
      constructor(callback: typeof observerCallback) { observerCallback = callback; }
      observe(target: Element) { observed.push(target); }
      disconnect() { disconnected = true; }
    },
  } as unknown as Window & typeof globalThis;
  let visibility = hidden ? "hidden" : "visible";
  let covered = initiallyCovered;
  let visibleButtonIndexes = [1];
  const doc = {
    get visibilityState() { return visibility; },
    addEventListener(type: string, listener: EventListener) { const set = docListeners.get(type) ?? new Set(); set.add(listener); docListeners.set(type, set); },
    removeEventListener(type: string, listener: EventListener) { docListeners.get(type)?.delete(listener); },
    elementFromPoint(x: number) { return covered ? ({}) : buttons[x < 150 ? 0 : 1]; },
  } as unknown as Document;
  const buttons = [0, 1].map((index) => ({
    getBoundingClientRect: () => {
      const left = index * 150 + 20;
      const top = visibleButtonIndexes.includes(index) ? 20 : -200;
      return { left, right: left + 100, top, bottom: top + 100, width: 100, height: 100 };
    },
    contains: () => false,
  } as unknown as HTMLButtonElement));
  return {
    buttons, scope, doc, listeners, docListeners,
    observe: (callback: () => void) => observeTimeAvailabilityVisibility(buttons, callback, scope, doc),
    intersect: (targets = observed) => observerCallback?.(targets.map((target) => {
      const isIntersecting = visibleButtonIndexes.includes(buttons.indexOf(target as HTMLButtonElement));
      return { target, isIntersecting, intersectionRatio: isIntersecting ? 0.6 : 0 };
    })),
    setVisibleButtons(...indexes: number[]) { visibleButtonIndexes = indexes; this.intersect(); },
    setHidden(value: boolean) { visibility = value ? "hidden" : "visible"; docListeners.get("visibilitychange")?.forEach((listener) => listener(new Event("visibilitychange"))); },
    setCovered(value: boolean) { covered = value; },
    dispatch(type: string) { listeners.get(type)?.forEach((listener) => listener(new Event(type))); },
    state: () => ({ disconnected, observed: observed.length }),
  };
}

test("observes every bookable button and sends only one impression for multiple visible buttons", async () => {
  const harness = createHarness();
  let impressions = 0;
  const stop = harness.observe(() => { impressions += 1; });
  assert.equal(harness.state().observed, 2);
  harness.intersect();
  await new Promise((resolve) => setTimeout(resolve, 420));
  assert.equal(impressions, 1);
  assert.equal(harness.state().disconnected, true);
  stop();
});

test("hidden tab and covered center do not start the visibility timer", async () => {
  const hidden = createHarness({ hidden: true });
  let impressions = 0;
  hidden.observe(() => { impressions += 1; });
  hidden.intersect();
  await new Promise((resolve) => setTimeout(resolve, 420));
  assert.equal(impressions, 0);

  const covered = createHarness({ covered: true });
  covered.observe(() => { impressions += 1; });
  covered.intersect();
  await new Promise((resolve) => setTimeout(resolve, 420));
  assert.equal(impressions, 0);
});

test("visibility interruption clears the timer and requires a fresh 400 ms", async () => {
  const harness = createHarness();
  let impressions = 0;
  harness.observe(() => { impressions += 1; });
  harness.intersect();
  await new Promise((resolve) => setTimeout(resolve, 250));
  harness.setHidden(true);
  await new Promise((resolve) => setTimeout(resolve, 220));
  assert.equal(impressions, 0);
  harness.setHidden(false);
  harness.intersect();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(impressions, 0);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(impressions, 1);
});

test("switching between buttons restarts the 400 ms interval for the newly visible button", async () => {
  const harness = createHarness();
  let impressions = 0;
  harness.observe(() => { impressions += 1; });
  harness.intersect();
  await new Promise((resolve) => setTimeout(resolve, 250));
  harness.setVisibleButtons(0);
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(impressions, 0);
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.equal(impressions, 1);
});

test("an earlier button appearing keeps the timer for the continuously visible button", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const harness = createHarness();
  let impressions = 0;
  const stop = harness.observe(() => { impressions += 1; });
  harness.intersect();
  context.mock.timers.tick(350);
  harness.setVisibleButtons(0, 1);
  context.mock.timers.tick(49);
  assert.equal(impressions, 0);
  context.mock.timers.tick(1);
  assert.equal(impressions, 1);
  stop();
});

test("missing IntersectionObserver is a safe no-op", () => {
  const harness = createHarness();
  Object.defineProperty(harness.scope, "IntersectionObserver", { value: undefined });
  let impressions = 0;
  const stop = observeTimeAvailabilityVisibility(harness.buttons, () => { impressions += 1; }, harness.scope, harness.doc);
  stop();
  assert.equal(impressions, 0);
});

test("scroll and resize immediately break continuity; unmount disconnects and clears listeners", async () => {
  const harness = createHarness();
  let impressions = 0;
  const stop = harness.observe(() => { impressions += 1; });
  harness.intersect();
  await new Promise((resolve) => setTimeout(resolve, 220));
  harness.setCovered(true);
  harness.dispatch("scroll");
  await new Promise((resolve) => setTimeout(resolve, 220));
  assert.equal(impressions, 0);
  harness.setCovered(false);
  harness.dispatch("resize");
  await new Promise((resolve) => setTimeout(resolve, 220));
  assert.equal(impressions, 0);
  stop();
  await new Promise((resolve) => setTimeout(resolve, 220));
  assert.equal(impressions, 0);
  assert.equal(harness.state().disconnected, true);
  assert.equal(harness.listeners.get("scroll")?.size ?? 0, 0);
  assert.equal(harness.listeners.get("resize")?.size ?? 0, 0);
  assert.equal(harness.docListeners.get("visibilitychange")?.size ?? 0, 0);
});
