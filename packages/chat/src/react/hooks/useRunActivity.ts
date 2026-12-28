/**
 * @module useRunActivity
 *
 * The live activity line for a running turn: `deriveRunActivity` over the message's events, a
 * one-second clock, and the one label table (`RUN_ACTIVITY_LABELS`). Returns `null` when inactive,
 * so the caller renders nothing and no timer runs.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { IsAnsweredCard } from '../../core/index.js';
import { deriveRunActivity, describeRunActivity } from '../../core/index.js';
import { useT } from './context.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";


type RunClock = { key: string | undefined; at: number };

/** A queued turn has no run id yet; learning it is not a new run. Only a different id restarts the clock. */
function runClock(current: RunClock | null, runKey: string | undefined, at: number): RunClock {
  if (current === null) return { key: runKey, at };
  if (current.key === undefined) return { key: runKey, at: current.at };
  return runKey === undefined || runKey === current.key ? current : { key: runKey, at };
}

/**
 * @param events - The running message's events.
 * @param active - True while the turn is in progress; the clock only ticks while true.
 * @param now - Clock source (default `Date.now`).
 * @param isAnsweredCard - Cards the person already answered (see `RunActivityOptions`).
 * @returns The activity line's text, or `null` when `active` is false.
 * @complexity O(n) in events per render (memoized on the events array and the answered predicate).
 */
export function useRunActivity(
  { events, active, startedAt, runKey }: { events: readonly AgentEvent[] | undefined; active: boolean; startedAt?: number | undefined; runKey?: string | undefined },
  { now = Date.now, isAnsweredCard }: { now?: (() => number) | undefined; isAnsweredCard?: IsAnsweredCard | undefined } = {},
): string | null {
  const t = useT();
  const state = useMemo(() => deriveRunActivity({ events: events }, { isAnsweredCard }), [events, isAnsweredCard]);
  const [, setTick] = useState(0);
  const run = useRef<RunClock | null>(null);
  const visible = useRef<{ count: number; at: number } | null>(null);

  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);

  if (!active) {
    // The run's clock start survives: a dropped stream can pause the line and bring the same run back.
    visible.current = null;
    return null;
  }
  const at = now();
  // A single run can pass through several signals, and can be reattached with a saved start time.
  run.current = runClock(run.current, runKey, at);
  if (visible.current?.count !== state.visibleCount) visible.current = { count: state.visibleCount, at };
  const seconds = Math.max(0, at - (startedAt ?? run.current.at)) / 1000;
  return describeRunActivity({ activity: state.activity, clock: { seconds, idleMs: at - visible.current.at }, t });
}
