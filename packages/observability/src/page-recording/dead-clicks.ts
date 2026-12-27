import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { settleTracker } from '@jini-ai/core/errors/idioms';
import type { BrowserActivity } from '../browser-activity.js';
import type { PageEnvironment, PageEvent } from './paint.js';

const DEFAULT_EFFECT_WINDOW_MS = 750;
const MAX_PENDING_CONTROLS = 32;
const controlMarker = 'data-observability-control';

function controlOf(target: unknown): Element | null {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return null;
  return target.closest(`[${controlMarker}]`);
}

function canHaveEffect(control: Element): boolean {
  // The host marks only actions expected to cause a change in this state.
  return control.getAttribute('data-observability-effect') === 'expected'
    && !control.closest(':disabled, [aria-disabled="true"], [inert]');
}

interface Pending { count: number; timer: ReturnType<typeof setTimeout> }

function pendingClicks(
  { observability, environment }: { observability: ObservabilityPort; environment: PageEnvironment },
  waitMs: number,
) {
  const pending = new Map<Element, Pending>();
  const changed = (): void => {
    for (const entry of pending.values()) clearTimeout(entry.timer);
    pending.clear();
  };
  function expire(control: Element, entry: Pending): void {
    pending.delete(control);
    // A control that disappeared, became inactive or was left behind should stay quiet.
    if (!control.isConnected || !canHaveEffect(control) || environment.document?.visibilityState === 'hidden') return;
    const repeated = entry.count > 1;
    const name = repeated ? 'RepeatedDeadClick' : 'DeadClick';
    const error = new Error(repeated ? 'Repeated clicks produced no observable change.' : 'The click produced no observable change.');
    error.name = name;
    settleTracker({ end: () => observability.reportError({
      error, context: { operation: repeated ? 'ui.repeated_dead_click' : 'ui.dead_click', level: 'warning' },
    }) });
  }
  function activate(control: Element): void {
    const existing = pending.get(control);
    if (existing) { existing.count++; return; }
    // Bound work on pages with a large number of active controls.
    if (pending.size >= MAX_PENDING_CONTROLS) return;
    const entry = { count: 1, timer: setTimeout(() => expire(control, entry), waitMs) };
    pending.set(control, entry);
  }
  return { activate, changed };
}

function visibleMutation({ target }: MutationRecord): boolean {
  // Read only visibility and structure. Text nodes convey that a change happened, never what it says.
  const node = target instanceof Element ? target : target.parentElement;
  return node !== null && !node.closest('[hidden], [inert], [aria-hidden="true"]');
}

function observePageChanges(environment: PageEnvironment, changed: () => void): () => void {
  const events = ['focusin', 'focusout', 'popstate', 'hashchange', 'scroll', 'pagehide'];
  for (const event of events) environment.addEventListener?.(event, changed, true);
  const root = environment.document as Document | undefined;
  // Non-DOM hosts can report a view change explicitly.
  const observer = root?.body && typeof MutationObserver !== 'undefined'
    ? new MutationObserver(records => { if (records.some(visibleMutation)) changed(); }) : undefined;
  if (observer && root?.body) observer.observe(root.body, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['aria-expanded', 'aria-selected', 'aria-checked', 'class', 'open', 'hidden', 'style'],
  });
  return () => {
    observer?.disconnect();
    for (const event of events) environment.removeEventListener?.(event, changed, true);
  };
}

function clickWindow(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(10_000, Math.max(100, value)) : DEFAULT_EFFECT_WINDOW_MS;
}

export function recordPageClicks(
  { environment, observability, activity }: { environment: PageEnvironment; observability: ObservabilityPort; activity: BrowserActivity | undefined },
  { effectWindowMs }: { effectWindowMs?: number | undefined },
): { changed(): void; dispose(): void } {
  const pending = pendingClicks({ environment, observability }, clickWindow(effectWindowMs));
  // Unconfigured pages have no control catalog and therefore no diagnostics to observe.
  if (activity === undefined) return { changed: pending.changed, dispose: pending.changed };
  const unlisten = activity.subscribe(({ kind }) => {
    if (kind === 'request' || kind === 'page') pending.changed();
  });
  const stopWatching = observePageChanges(environment, pending.changed);
  const click = ({ target }: PageEvent) => {
    const control = controlOf(target);
    const label = control?.getAttribute(controlMarker);
    if (!control || !label || !activity.record({ kind: 'click', label })) return;
    if (canHaveEffect(control)) pending.activate(control);
  };
  environment.addEventListener?.('click', click, true);
  return {
    changed: pending.changed,
    dispose: () => {
      environment.removeEventListener?.('click', click, true);
      unlisten();
      stopWatching();
      pending.changed();
    },
  };
}
