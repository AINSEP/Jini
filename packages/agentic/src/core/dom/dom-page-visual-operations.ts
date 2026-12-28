import type { ReorderPageList } from '@jini-ai/core/contracts/site/agentic-dom';
import type { PageDriver } from '../page-driver.js';
import { dragPageTarget } from './dom-page-drag.js';
import type { DomTargetScope } from './dom-page-target-interactions.js';
import { publicElement } from './publication-filter.js';

/** How the marker is drawn. Inline styles, so no stylesheet or CSP allowance is needed. */
const HIGHLIGHT_STYLE = {
  outline: '3px solid #e11d48',
  'outline-offset': '2px',
  'border-radius': '4px',
} as const;

/**
 * Upper bound on {@link createDomPageDriver}'s `settle`.
 *
 * A hidden tab stops delivering animation frames, so waiting for one never returns — and a
 * background tab is exactly where an agent-driven page ends up while the user works elsewhere.
 * This is the ceiling that keeps every write bounded regardless.
 */
const SETTLE_TIMEOUT_MS = 120;

export function revealDomElement({ element }: { element: Element }): void {
  if (typeof element.scrollIntoView === 'function') element.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/**
 * Active markers keyed by element, so re-highlighting the same element restarts rather than
 * stacks — and carrying the styling to put back, which must be captured once before each
 * highlight. Re-reading the element on a restart before restoring would snapshot the marker itself, and the
 * element would keep it forever: a capability classified `read` precisely because it is
 * transient would permanently change how someone's page looks.
 */
const highlights = new WeakMap<HTMLElement, {
  timer: ReturnType<typeof setTimeout>;
  restore: () => void;
}>();

function markElement({ style }: HTMLElement): () => void {
  const changes = Object.entries(HIGHLIGHT_STYLE).map(([property, value]) => {
    const previous = style.getPropertyValue(property);
    const priority = style.getPropertyPriority(property);
    style.setProperty(property, value);
    // Read back the browser's serialization, which may normalize colors.
    const marker = style.getPropertyValue(property);
    return () => {
      if (style.getPropertyValue(property) === marker && !style.getPropertyPriority(property)) {
        style.setProperty(property, previous, priority);
      }
    };
  });
  return () => { for (const restore of changes) restore(); };
}

/** Draw a temporary outline on an already resolved target, without scrolling. */
function markDomTarget({ element, durationMs }: { element: HTMLElement; durationMs: number }): void {
  const active = highlights.get(element);
  if (active !== undefined) {
    clearTimeout(active.timer);
    // Restore the last capture on a restart; see the map's own doc for what re-reading would cost.
    active.restore();
  }
  const restore = markElement(element);
  const timer = setTimeout(() => {
    // Restore what was there rather than clearing: the element may have had its own outline.
    restore();
    highlights.delete(element);
  }, durationMs);
  highlights.set(element, { timer, restore });
}

export function activateAgentControl({ control }: { control: HTMLElement }, _optional: Record<string, never> = {}): void {
  control.click();
  // Navigation and rerenders can remove the target before it can be outlined.
  if (control.isConnected) markDomTarget({ element: control, durationMs: 1200 });
}

export function createDomVisualOperations(
  { find }: { find: (handle: string, action: string) => Element },
): Pick<PageDriver, 'settle' | 'highlight' | 'scrollTo'> {
  return {
    /**
     * Two animation frames — long enough for a framework to have re-rendered and the browser to
     * have painted — or {@link SETTLE_TIMEOUT_MS}, whichever lands first. Without the timeout this
     * would hang for the whole life of a backgrounded tab; without the frames every write would
     * report its own target unchanged, because the read would beat the render.
     */
    async settle(_required: Record<string, never>, _optional: Record<string, never> = {}) {
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        // No re-entry guard: whichever side loses the race calls this again, and both of its
        // effects are already idempotent — clearing an elapsed timer is a no-op, and a second
        // `resolve` on a settled promise is ignored. A flag here would only be a branch nothing
        // can distinguish.
        const finish = (): void => {
          if (timer !== undefined) clearTimeout(timer);
          resolve();
        };
        const raf = globalThis.requestAnimationFrame;
        // With no animation frames to wait for, one macrotask is the whole mechanism, and waiting
        // the full ceiling on every write would be pure latency.
        timer = setTimeout(finish, typeof raf === 'function' ? SETTLE_TIMEOUT_MS : 0);
        if (typeof raf === 'function') raf(() => raf(finish));
      });
    },

    async highlight({ handle, durationMs }: { handle: string; durationMs: number }, _optional: Record<string, never> = {}) {
      const element = find(handle, 'highlight');
      // Same refusal as `click()`, for the same reason: an SVG (or other non-HTMLElement) target
      // has no `.style` to draw an outline on, so silently returning here drew nothing while
      // `page-executor.ts` unconditionally reports the highlight as successful — a guaranteed
      // false positive with no way for the caller to tell. Refusing makes that visible instead.
      if (!(element instanceof HTMLElement)) throw new Error(`"${handle}" is not highlightable`);
      // Embedded DOMs may omit scrolling; highlighting must still restore its styles.
      // Scroll before touching the previous timer or styles in case scrolling throws.
      revealDomElement({ element });
      markDomTarget({ element, durationMs });
    },

    async scrollTo({ handle }: { handle: string }, _optional: Record<string, never> = {}) {
      const element = find(handle, 'scrollTo');
      // Revealing a clicked control is best-effort in DOMs without layout (including jsdom).
      revealDomElement({ element });
    },
  };
}

function hoverEvents({ scope, element, signal }: { scope: DomTargetScope; element: Element; signal?: AbortSignal | undefined }): void {
  const { x, y, width, height } = element.getBoundingClientRect();
  const pointer = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  const coordinates = { clientX: x + width / 2, clientY: y + height / 2, pointerType: 'mouse', pointerId: 1, isPrimary: true };
  // Compatibility mouse events also reach app handlers such as onMouseEnter.
  const canHover = (): boolean => scope.root.contains(element) && publicElement({ element });
  for (const phase of ['over', 'enter', 'move']) {
    if (!canHover()) return;
    const init = { ...coordinates, bubbles: phase !== 'enter', composed: phase !== 'enter', cancelable: phase !== 'enter' };
    signal?.throwIfAborted();
    element.dispatchEvent(new pointer(`pointer${phase}`, init));
    signal?.throwIfAborted();
    if (canHover()) element.dispatchEvent(new MouseEvent(`mouse${phase}`, init));
  }
}

export function bindDomPointerInteractions(
  { scope }: { scope: DomTargetScope },
  { reorder }: { reorder?: ReorderPageList | undefined } = {},
): Pick<PageDriver, 'hover' | 'drag'> {
  return {
    async hover({ handle }, { signal } = {}): Promise<void> {
      const element = scope.region(handle);
      scope.assertActive({ element, handle, action: 'hover' });
      signal?.throwIfAborted();
      scope.reveal({ element });
      hoverEvents({ scope, element, signal });
    },
    drag: (input, options = {}) => dragPageTarget({ scope, input, reorder }, options),
  };
}
