/**
 * @file Pure scroll rules for `MessageList` (no DOM, no React), split out so the component file
 * holds no logic.
 */
import type { ChatMessage } from '../../core/index.js';

/** Slack, in px, for treating "close enough to the bottom" as "at the bottom" — a fractional
 * scrollHeight/clientHeight rounding difference should not by itself stop the sticky-follow. */
const AT_BOTTOM_THRESHOLD_PX = 4;

/** A position this close to the bottom IS the bottom: only fractional rounding separates them. */
const ROUNDING_PX = 1;

function distanceFromBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }): number {
  return el.scrollHeight - el.scrollTop - el.clientHeight;
}

/** Whether the transcript is taller than its box, i.e. there is anywhere to scroll at all. */
export function hasOverflow(el: { scrollHeight: number; clientHeight: number }): boolean {
  return el.scrollHeight - el.clientHeight > AT_BOTTOM_THRESHOLD_PX;
}

/**
 * The sticky-follow flag after a `scroll` event.
 *
 * A move UP (the position went down since the last event) unsticks, even inside the bottom slack:
 * otherwise a small scroll up is followed straight back down. A move up that lands exactly on the
 * bottom is the browser clamping the position (the box grew taller), not the user. Without such a
 * move, at the bottom re-sticks. A `scroll` event is dispatched a frame after the scroll that caused it, so the
 * event for an auto-scroll can arrive after more streamed rows already grew the content: the
 * position is unchanged but no longer at the bottom. Reading that as "the user scrolled away" is
 * what left a tool-heavy run's final reply below the fold (demo dry-run, 2026-10-05).
 * When a row above the viewport shrinks, browser scroll anchoring can lower the position by the
 * lost height. Treat only motion beyond that adjustment as scrolling away.
 */
export function nextStickToBottom(
  el: { scrollHeight: number; scrollTop: number; clientHeight: number },
  { wasSticking, previousScrollTop, previousScrollHeight = el.scrollHeight }: {
    wasSticking: boolean; previousScrollTop: number; previousScrollHeight?: number;
  },
): boolean {
  const shrink = Math.max(0, previousScrollHeight - el.scrollHeight);
  const movedUp = el.scrollTop < previousScrollTop - shrink;
  const distance = distanceFromBottom(el);
  if (movedUp && distance > ROUNDING_PX) return false;
  return wasSticking || distance <= AT_BOTTOM_THRESHOLD_PX;
}

/**
 * Whether `next` starts a turn the user themself asked for, relative to `previous`: a user message
 * that was not there before (a send — `useConversation.sendMessage` appends it optimistically), or
 * an assistant message that newly entered `runStatus: 'queued'` (a retry, which resets the existing
 * assistant message in place rather than appending one). Streamed chatter on an already-running
 * turn is neither, so it never counts.
 */
export function startsNewTurn({ previous, next }: { previous: readonly ChatMessage[]; next: readonly ChatMessage[] }): boolean {
  const previousById = new Map(previous.map((message) => [message.id, message]));
  return next.some((message) => {
    const before = previousById.get(message.id);
    if (message.role === 'user') return before === undefined;
    return message.runStatus === 'queued' && before?.runStatus !== 'queued';
  });
}
