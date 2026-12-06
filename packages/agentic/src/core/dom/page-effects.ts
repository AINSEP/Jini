export interface PageEffectsRequired {
  readonly reducedMotion: (required: Record<string, never>) => boolean;
  readonly scroll: (required: { element: Element; options: ScrollIntoViewOptions }) => void;
  readonly timers: {
    schedule(required: { callback: () => void; delayMs: number }): unknown;
    cancel(required: { handle: unknown }): void;
  };
  readonly highlightClass: string;
  readonly fadeAnimationName: string;
  readonly cleanupFallbackMs: number;
}

export interface PageEffects {
  applyHighlight(required: { element: Element }): void;
  scrollToElement(required: { element: Element }): void;
  clearHighlight(): void;
  dispose(): void;
}

interface ActiveHighlight {
  readonly element: Element;
  readonly onEnd: EventListener;
  timer?: { handle: unknown };
}

/** Owns one browser highlight, without resolving targets or taking any control action. */
export function createPageEffects(required: PageEffectsRequired): PageEffects {
  const { timers, highlightClass, fadeAnimationName, cleanupFallbackMs, reducedMotion, scroll } = required;
  if (!Number.isFinite(cleanupFallbackMs) || cleanupFallbackMs < 0) throw new Error('Set a finite, non-negative page highlight deadline.');
  let current: ActiveHighlight | undefined;
  let disposed = false;

  function clearHighlight(): void {
    const old = current;
    if (!old) return;
    // Drop ownership before canceling because a timer provider can deliver a late callback.
    current = undefined;
    old.element.removeEventListener('animationend', old.onEnd);
    old.element.classList.remove(highlightClass);
    if (old.timer) timers.cancel(old.timer);
  }

  function applyHighlight({ element }: { element: Element }): void {
    if (disposed) return;
    if (reducedMotion({})) return clearHighlight();
    // Repeated highlights of the same element retain their original cleanup deadline.
    if (current?.element === element) return;
    clearHighlight();
    if (element.classList.contains(highlightClass)) return;
    const release = () => { if (current === highlight) clearHighlight(); };
    const highlight: ActiveHighlight = { element, onEnd: event => {
      // A descendant's animation or a different animation on this element is not our fade.
      if (event.target === element && (event as AnimationEvent).animationName === fadeAnimationName) release();
    } };
    element.classList.add(highlightClass);
    element.addEventListener('animationend', highlight.onEnd);
    current = highlight;
    const handle = timers.schedule({ delayMs: cleanupFallbackMs, callback: release });
    if (current === highlight) highlight.timer = { handle };
    else timers.cancel({ handle });
  }

  return {
    applyHighlight, clearHighlight,
    scrollToElement({ element }): void {
      if (!disposed) scroll({ element, options: { behavior: reducedMotion({}) ? 'instant' : 'smooth', block: 'center' } });
    },
    dispose(): void { disposed = true; clearHighlight(); },
  };
}
