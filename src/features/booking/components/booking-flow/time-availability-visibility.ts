type VisibilityObserverEntry = Pick<IntersectionObserverEntry, "target" | "isIntersecting" | "intersectionRatio">;

/** Tracks one availability impression after a continuous, unobscured 400 ms. */
export function observeTimeAvailabilityVisibility(
  buttons: readonly HTMLButtonElement[],
  onVisible: () => void,
  scope: Window & typeof globalThis = window,
  doc: Document = document,
) {
  if (!buttons.length || typeof scope.IntersectionObserver === "undefined") return () => {};

  const intersecting = new Set<Element>();
  let timer: number | null = null;
  let timedButton: HTMLButtonElement | null = null;
  let sent = false;
  const clearTimer = () => {
    if (timer !== null) scope.clearTimeout(timer);
    timer = null;
    timedButton = null;
  };
  const isVisible = (button: HTMLButtonElement) => {
    if (!intersecting.has(button) || doc.visibilityState !== "visible") return false;
    const rect = button.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const left = Math.max(0, rect.left);
    const right = Math.min(scope.innerWidth, rect.right);
    const top = Math.max(0, rect.top);
    const bottom = Math.min(scope.innerHeight, rect.bottom);
    const visibleArea = Math.max(0, right - left) * Math.max(0, bottom - top);
    if (visibleArea / (rect.width * rect.height) < 0.55) return false;
    const hit = doc.elementFromPoint(Math.min(scope.innerWidth - 1, Math.max(0, rect.left + rect.width / 2)),
      Math.min(scope.innerHeight - 1, Math.max(0, rect.top + rect.height / 2)));
    return Boolean(hit && (hit === button || button.contains(hit)));
  };
  const evaluate = () => {
    if (sent) return;
    const visibleButton = buttons.find(isVisible) ?? null;
    if (!visibleButton) {
      clearTimer();
      return;
    }
    if (timer !== null && timedButton === visibleButton) return;
    clearTimer();
    timedButton = visibleButton;
    timer = scope.setTimeout(() => {
      timer = null;
      const stillVisibleButton = buttons.find(isVisible) ?? null;
      if (sent || stillVisibleButton !== timedButton) {
        timedButton = null;
        return;
      }
      sent = true;
      onVisible();
      observer.disconnect();
      doc.removeEventListener("visibilitychange", evaluate);
      scope.removeEventListener("scroll", evaluate, true);
      scope.removeEventListener("resize", evaluate);
    }, 400);
  };
  const observer = new scope.IntersectionObserver((entries: VisibilityObserverEntry[]) => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.intersectionRatio >= 0.55) intersecting.add(entry.target);
      else intersecting.delete(entry.target);
    }
    evaluate();
  }, { threshold: [0, 0.55, 1] });
  buttons.forEach((button) => observer.observe(button));
  doc.addEventListener("visibilitychange", evaluate);
  scope.addEventListener("scroll", evaluate, { capture: true, passive: true });
  scope.addEventListener("resize", evaluate);
  return () => {
    observer.disconnect();
    clearTimer();
    doc.removeEventListener("visibilitychange", evaluate);
    scope.removeEventListener("scroll", evaluate, true);
    scope.removeEventListener("resize", evaluate);
  };
}
