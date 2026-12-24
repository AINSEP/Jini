/**
 * @file Calls held back until their end shows whether they may fold, with everything that runs inside
 * them. A held call and its descendants are one unit: all of it is written, or all of it is counted.
 * Nothing is written and then removed.
 */
import { SLOW_WORK_MS } from '@jini-ai/core/contracts/observability';
import type { SpanEnd, SpanStart } from './contract.js';
import type { SpanWriter, Tallies } from './repeat-tallies.js';

/** Past this, the oldest held call is written to make room for the next. */
const MAX_HELD = 10_000;

/** A span with no row yet. Only the outermost of a unit has no `parent`, and only it has a `timer`. */
export interface HeldSpan {
  start: SpanStart;
  end?: SpanEnd | undefined;
  parent?: HeldSpan | undefined;
  readonly children: Set<HeldSpan>;
  timer?: NodeJS.Timeout | undefined;
}

export function allEnded(span: HeldSpan): boolean {
  return span.end !== undefined && [...span.children].every(allEnded);
}

/** `markLost` is told each span that will never have a row, so nothing saved later points at it. */
export function createHeldTraces({ writer, tallies, markLost }: {
  writer: SpanWriter; tallies: Tallies; markLost: (spanId: string) => void;
}) {
  const held = new Map<string, HeldSpan>();

  function release(span: HeldSpan): void {
    clearTimeout(span.timer);
    held.delete(span.start.spanId);
    span.parent?.children.delete(span);
  }
  function emit(span: HeldSpan): void {
    release(span);
    writer.recordSpan(span.start);
    if (span.end !== undefined) writer.finishSpan(span.end);
    for (const child of span.children) emit(child);
    // Calls already counted under an ended parent have nothing left to wait for.
    if (span.end !== undefined) tallies.write(span.start.spanId);
  }
  /** Writes the whole unit that holds `span`. */
  function write(span: HeldSpan): void {
    let outermost = span;
    while (outermost.parent !== undefined) outermost = outermost.parent;
    emit(outermost);
  }
  /** Counts an ended call and everything in it into `scopeId`, writing no row of its own. */
  function fold(span: HeldSpan, scopeId: string): void {
    release(span);
    markLost(span.start.spanId);
    if (span.end !== undefined) tallies.add(scopeId, span.start, span.end);
    for (const child of span.children) fold(child, scopeId);
    tallies.merge(span.start.spanId, scopeId);
  }

  return {
    get: (spanId: string): HeldSpan | undefined => held.get(spanId),
    write,
    fold,
    writeWhere(matches: (start: SpanStart) => boolean): void {
      // Writing removes entries; a removed entry is not visited.
      for (const span of held.values()) if (matches(span.start)) write(span);
    },
    /** Inside `parent` when given; else the outermost, saved if it is still open after `SLOW_WORK_MS`. */
    hold(start: SpanStart, parent?: HeldSpan): void {
      const span: HeldSpan = { start, parent, children: new Set() };
      if (parent !== undefined) parent.children.add(span);
      else {
        span.timer = setTimeout(() => emit(span), SLOW_WORK_MS);
        span.timer.unref();
      }
      held.set(start.spanId, span);
      const oldest = held.size > MAX_HELD ? held.values().next().value : undefined;
      if (oldest !== undefined) write(oldest);
    },
    /** The outermost call leaves no record. What ran inside it is still counted, or saved if unfinished. */
    drop(span: HeldSpan): void {
      release(span);
      markLost(span.start.spanId);
      for (const child of span.children) {
        if (allEnded(child)) fold(child, '');
        else {
          child.parent = undefined;
          child.start = { ...child.start, parentSpanId: null };
          emit(child);
        }
      }
      tallies.merge(span.start.spanId, '');
    },
  };
}
