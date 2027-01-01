/**
 * @file `MessageList`'s scroll-anchoring state, split out of the component per this package's
 * hooks-file convention (see `AttachmentPreviewModal.hooks.ts`). Pure DOM scroll-anchoring via a ref
 * lives here (presentational), not in the headless `useConversation` hook, per that hook's own
 * "transport-agnostic hooks never touch DOM" contract.
 */
import {
  useCallback, useEffect, useMemo, useRef, useState,
  type KeyboardEvent, type PointerEvent, type RefObject, type TouchEvent, type UIEvent, type WheelEvent,
} from 'react';
import { conversationUsage, type ChatUsageSummary } from '../../core/turn-usage.js';
import { projectAcceptedInputEvents } from '../../core/accepted-input.js';
import type { ChatMessage } from '../../core/index.js';
import { hasOverflow, nextStickToBottom, startsNewTurn } from './MessageList.rules.js';

interface MessageListAutoScroll {
  containerRef: RefObject<HTMLDivElement | null>;
  onScroll: (event: UIEvent<HTMLElement>) => void;
  scrollInput?: ReturnType<typeof useScrollInput>['handlers'];
  /** True while the user has scrolled up away from the newest messages. */
  awayFromLatest: boolean;
  /** Scrolls to the newest message and resumes following new output. */
  jumpToLatest: () => void;
  /** True while the transcript is taller than its box — the "Jump to top" arrow needs somewhere to go. */
  scrollable: boolean;
  /** Scrolls to the oldest message and stops following new output. */
  jumpToTop: () => void;
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

/** Recompute costs once per immutable transcript snapshot, including saved history on reload. */
export function useConversationUsage({ messages }: { messages: readonly ChatMessage[] }, _optional = {}) {
  const previous = useRef(new Map<string, ChatUsageSummary>());
  return useMemo(() => {
    // Usage and rendering must see the same answer boundaries, including receipts rebuilt on reload.
    const next = conversationUsage({ messages: messages.map(message => message.events === undefined ? message : {
      ...message, events: projectAcceptedInputEvents({ events: message.events }),
    }) });
    // Keep an unchanged summary's identity so memoized rows skip re-rendering while a run streams.
    for (const [id, summary] of next) {
      const old = previous.current.get(id);
      if (old && JSON.stringify(old) === JSON.stringify(summary)) next.set(id, old);
    }
    previous.current = next;
    return next;
  }, [messages]);
}

type ScrollDirection = 'up' | 'down' | 'either';
const SCROLL_KEYS: Readonly<Partial<Record<string, ScrollDirection>>> = {
  ArrowUp: 'up', PageUp: 'up', Home: 'up',
  ArrowDown: 'down', PageDown: 'down', End: 'down', ' ': 'down',
};

// Native scrolling can settle after the input dispatch, particularly during a touch fling.
const SCROLL_INPUT_WINDOW_MS = 200;

function scrollPosition(el: HTMLElement) {
  return { top: el.scrollTop, height: el.scrollHeight, viewport: el.clientHeight };
}

function sameScrollGeometry(a: ReturnType<typeof scrollPosition>, b: ReturnType<typeof scrollPosition>): boolean {
  return a.height === b.height && a.viewport === b.viewport;
}

function allowsScrollDirection(direction: ScrollDirection, delta: number): boolean {
  if (delta === 0) return false;
  return direction === 'either' || (direction === 'up') === (delta < 0);
}

function isScrollbarPointer(event: PointerEvent<HTMLElement>): boolean {
  if (event.button !== 0 || event.target !== event.currentTarget) return false;
  const el = event.currentTarget;
  if (!hasOverflow(el) || el.offsetWidth <= el.clientWidth) return false;
  // The client box excludes the scrollbar gutter, including when it is on the left.
  const contentLeft = el.getBoundingClientRect().left + el.clientLeft;
  return event.clientX < contentLeft || event.clientX >= contentLeft + el.clientWidth;
}

function handlesScrollKey(event: KeyboardEvent<HTMLElement>): boolean {
  const target = event.target;
  if (target === event.currentTarget) return true;
  // A focused link can scroll its enclosing transcript. Editing controls own their navigation keys.
  if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return false;
  if (target.closest('input, textarea, select, [contenteditable], [role="textbox"], [role="slider"]')) return false;
  return event.key !== ' ' || !target.closest('button, summary, [role="button"]');
}

function useScrollInput() {
  const pending = useRef<(ReturnType<typeof scrollPosition> & { direction: ScrollDirection; until: number }) | null>(null);
  const touchY = useRef<number | undefined>(undefined);
  // `scrollTop` at the previous `scroll` event — `nextStickToBottom` needs the direction of travel.
  // Only scroll events write it (a browser fires one for programmatic scrolls too). The previous
  // implementation started at Infinity, "no position seen yet", so a first event away from the
  // bottom unsticks as it always did. Here null waits for the first eligible input.
  const lastScroll = useRef<ReturnType<typeof scrollPosition> | null>(null);

  function record(el: HTMLElement, direction: ScrollDirection, until = performance.now() + SCROLL_INPUT_WINDOW_MS) {
    const position = scrollPosition(el);
    const previous = lastScroll.current;
    // The compositor can apply a passive wheel or touch movement before delivering its input event.
    const beforeInput = previous && sameScrollGeometry(previous, position) ? previous : position;
    pending.current = { ...beforeInput, direction, until };
  }

  function userScroll(el: HTMLElement): number | undefined {
    const position = scrollPosition(el);
    lastScroll.current = position;
    const input = pending.current;
    if (!input) return undefined;
    const now = performance.now();
    // An offset reported with new geometry can come from scroll anchoring or clamping.
    if (now > input.until || !sameScrollGeometry(input, position)) {
      pending.current = null;
      return undefined;
    }
    if (!allowsScrollDirection(input.direction, position.top - input.top)) return undefined;
    pending.current = { ...position, direction: input.direction, until: Math.max(input.until, now + SCROLL_INPUT_WINDOW_MS) };
    return input.top;
  }

  function onWheel(event: WheelEvent<HTMLElement>) {
    if (event.defaultPrevented || event.ctrlKey || event.deltaY === 0) return;
    record(event.currentTarget, event.deltaY < 0 ? 'up' : 'down');
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || !handlesScrollKey(event)) return;
    const key = event.key === ' ' && event.shiftKey ? 'PageUp' : event.key;
    const direction = SCROLL_KEYS[key];
    if (direction) record(event.currentTarget, direction);
  }

  function onTouchStart(event: TouchEvent<HTMLElement>) {
    touchY.current = event.touches[0]?.clientY;
  }

  function onTouchMove(event: TouchEvent<HTMLElement>) {
    if (event.defaultPrevented || event.touches.length !== 1) return;
    const y = event.touches[0]?.clientY;
    const previous = touchY.current;
    touchY.current = y;
    if (y === undefined || previous === undefined || y === previous) return;
    record(event.currentTarget, y > previous ? 'up' : 'down');
  }

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    // The browser can hold the thumb without moving and resume without a new pointerdown.
    if (isScrollbarPointer(event)) record(event.currentTarget, 'either', Infinity);
  }

  function releaseScrollbar() {
    if (pending.current?.direction === 'either') {
      pending.current.until = performance.now() + SCROLL_INPUT_WINDOW_MS;
    }
  }

  const clear = useCallback(() => { pending.current = null; }, []);
  return {
    handlers: {
      onWheel, onKeyDown, onTouchStart, onTouchMove, onPointerDown,
      onPointerUp: releaseScrollbar, onPointerCancel: releaseScrollbar, onScrollEnd: clear,
    },
    userScroll,
    clear,
  };
}

export function useMessageListAutoScroll(
  { messages, scrollIntent }: { messages: ChatMessage[]; scrollIntent: boolean },
  { onScrolled, reducedMotion = prefersReducedMotion }: { onScrolled?: () => void; reducedMotion?: () => boolean } = {},
): MessageListAutoScroll {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { handlers: scrollInput, userScroll, clear: clearScrollInput } = useScrollInput();
  // Whether the transcript was scrolled to its bottom as of the last user scroll or programmatic
  // scroll-to-bottom — read by the ResizeObserver effect below, which only ever sees the DOM AFTER a
  // resize already happened and so cannot recompute "was this at the bottom" from current values.
  // Starts true: a freshly mounted pane opens on the latest turn, same as scrollIntent's own default.
  const stickToBottomRef = useRef(true);
  const previousMessagesRef = useRef<readonly ChatMessage[]>(messages);
  // Read the latest callback without making callback identity trigger an extra scroll.
  const onScrolledRef = useRef(onScrolled);
  onScrolledRef.current = onScrolled;
  // State mirror of `!stickToBottomRef.current` for the "Jump to latest" button; the ref stays the
  // source of truth for the scroll effects, which must not wait for a render.
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  // Whether there is history above to jump up to; refreshed on scroll and whenever rows change size.
  const [scrollable, setScrollable] = useState(false);

  // The send check runs before the scroll in this effect so a send re-sticks in time for that same
  // commit's scroll. The user's own send (or retry) is an explicit "take me to the latest turn":
  // without this, a user who had scrolled up to read history and then sent stayed parked up there,
  // because the stick gate below — correct for streamed chatter — also swallowed their own send.
  // Ordinary streamed updates keep the current follow state so readers can stay parked in history.
  useEffect(() => {
    const previous = previousMessagesRef.current;
    previousMessagesRef.current = messages;
    if (startsNewTurn({ previous, next: messages })) {
      stickToBottomRef.current = true;
      setAwayFromLatest(false);
    }

    // Gated on `stickToBottomRef`, same as the ResizeObserver effect below: `scrollIntent` turns
    // true on EVERY streamed event (tool-call chatter included, not just a finished reply — see
    // `useConversation.applyRunToAssistantMessage`), so scrolling unconditionally here yanked a user
    // who had deliberately scrolled up to read history back to the bottom on the very next chunk
    // (owner-reported, 2026-08-30). `stickToBottomRef` already reflects the user's own last scroll
    // gesture via the `onScroll` handler below, captured BEFORE this content change, so it is safe
    // to trust here. Follow the final transcript render even after the transport has acknowledged
    // its last scroll.
    const el = containerRef.current;
    // Gated on `stickToBottomRef`, same as the ResizeObserver effect below: `scrollIntent` turns
    // true on EVERY streamed event (tool-call chatter included, not just a finished reply — see
    // `useConversation.applyRunToAssistantMessage`), so scrolling unconditionally here yanked a user
    // who had deliberately scrolled up to read history back to the bottom on the very next chunk
    // (owner-reported, 2026-08-30). `stickToBottomRef` already reflects the user's own last scroll
    // gesture via the `onScroll` handler below, captured BEFORE this content change, so it is safe
    // to trust here.
    if (el && stickToBottomRef.current && (scrollIntent || previous !== messages)) {
      clearScrollInput();
      el.scrollTop = el.scrollHeight;
    }
    if (scrollIntent) onScrolledRef.current?.();
  }, [scrollIntent, messages, clearScrollInput]);

  // Re-sticks to the bottom when a message ROW grows after mount with no accompanying `messages`
  // change — the exact case an embedded MCP-UI/A2UI surface hits: it mounts at an initial guessed
  // height (`preferredFrameSize` or `DEFAULT_INITIAL_HEIGHT`), then reports its real, often much
  // taller content height asynchronously via `ui/notifications/size-changed`, entirely inside that
  // surface's own React state (`McpUiHost`). The effect above never re-runs for that, so without this
  // a surface which grows after the one-shot scroll leaves its own action buttons — or, once it
  // resolves, the assistant's next reply — below the stale "bottom" with nothing to bring them back
  // into view. Observe each direct child (one per message row) because the container's own box is
  // held fixed by its flex/overflow layout as rows grow. Only its content grows, which
  // `ResizeObserver` only reports for the element whose box is actually changing. Observe the
  // container as well so a viewport resize re-clamps the bottom even if no row grows.
  // Re-created per `messages` change so a newly mounted row is observed too. Gated on
  // `stickToBottomRef` so a human who scrolled up to read history is never yanked back down by an
  // unrelated row resizing elsewhere in the transcript.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver !== 'function') return undefined;
    const follow = () => {
      setScrollable(hasOverflow(el));
      if (!stickToBottomRef.current) return;
      clearScrollInput();
      el.scrollTop = el.scrollHeight;
    };
    // Measuring the composer changes transcript padding during resize delivery. Observe
    // the outer viewport and follow the padding write separately, after it takes effect.
    const pane = el.closest('.jini-chat-pane');
    const observer = new ResizeObserver(follow);
    observer.observe(el, { box: pane ? 'border-box' : 'content-box' });
    for (const child of Array.from(el.children)) observer.observe(child);
    const padding = pane && new MutationObserver(follow);
    if (pane) padding?.observe(pane, { attributes: true, attributeFilter: ['style'] });
    return () => {
      padding?.disconnect();
      observer.disconnect();
    };
  }, [messages, clearScrollInput]);

  const onScroll = (event: UIEvent<HTMLElement>) => {
    const el = event.currentTarget;
    const previousScrollTop = userScroll(el);
    if (previousScrollTop !== undefined) {
      stickToBottomRef.current = nextStickToBottom(el, {
        wasSticking: stickToBottomRef.current,
        previousScrollTop,
      });
      setAwayFromLatest(!stickToBottomRef.current);
    }
    setScrollable(hasOverflow(el));
  };

  const jumpToLatest = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    // Re-stick first: a smooth scroll's own events move down, which never unsticks, so output that
    // streams in during the animation is followed too. Clear any pending input before starting it.
    clearScrollInput();
    stickToBottomRef.current = true;
    setAwayFromLatest(false);
    el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [reducedMotion, clearScrollInput]);

  const jumpToTop = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    clearScrollInput();
    // Unstick first, mirroring jumpToLatest: otherwise output streaming in during the smooth scroll
    // re-sticks via the ResizeObserver and yanks the reader straight back down.
    stickToBottomRef.current = false;
    setAwayFromLatest(true);
    el.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [reducedMotion, clearScrollInput]);

  return { containerRef, onScroll, scrollInput, awayFromLatest, jumpToLatest, scrollable, jumpToTop };
}
