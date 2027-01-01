/** Pull-only resource readings. The host's sampler owns sampling policy and process attribution. */
import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createConsoleLogger, type Logger } from "@jini-ai/core/primitives";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { useCallback, useEffect, useRef, useState } from "react";

/** The one request field the sampler receives: an open panel asks for the faster cadence. */
export interface ResourceReadingsRequest {
  panelOpen: boolean;
}

/** The only snapshot field this hook reads: the sampler's cadence for the next visible poll. */
export interface ResourceReadingsSnapshot {
  readonly pollIntervalMs: number;
}

/** Effects at the renderer boundary; fakes need neither a desktop shell nor real timers. */
export interface ResourceReadingsPorts<TSnapshot extends ResourceReadingsSnapshot> {
  /** The host's sampler bridge lookup. `undefined` (or no `getResources`) means a stale preload: no polling. */
  getBridge: () => { getResources?: (input: ResourceReadingsRequest) => Promise<TSnapshot> } | undefined;
  /** The visibility source: polling stops while it is hidden. */
  document: {
    readonly hidden: boolean;
    addEventListener: (event: "visibilitychange", listener: () => void) => void;
    removeEventListener: (event: "visibilitychange", listener: () => void) => void;
  };
  setTimer: (input: { run: () => void; delay: number }) => number;
  clearTimer: (input: { id: number }) => void;
  logger?: Pick<Logger, "error">;
  reporter?: Pick<ErrorReporter, "record">;
}

type ReadingStatus<T> = { snapshot: T | null; error: string | null; retry: () => void };
type ReadingInput<T extends ResourceReadingsSnapshot> = ResourceReadingsRequest & { ports: ResourceReadingsPorts<T> };

/** Request status to keep the last successful reading alongside a safe failure message. */
export function useResourceReadings<T extends ResourceReadingsSnapshot>(
  input: ReadingInput<T>, options: { refreshKey?: string; withStatus: true },
): ReadingStatus<T>;
/**
 * Read one shared snapshot while the host document is visible. Returns null on IPC failure or
 * stale preload; native errors never enter the UI. Cleanup removes the listener and timer.
 * A shared promise serializes reads even when opening the panel replaces the effect mid-request.
 * A changed refreshKey requests a reading after a site lifecycle change, retaining the normal cadence.
 * Keep `ports` stable: it is an effect dependency.
 * @example const snapshot = useResourceReadings({ panelOpen, ports });
 * @complexity O(1) work/state per poll beyond the existing main-process IPC.
 */
export function useResourceReadings<T extends ResourceReadingsSnapshot>(
  input: ReadingInput<T>, options?: { refreshKey?: string },
): T | null;
export function useResourceReadings<TSnapshot extends ResourceReadingsSnapshot>(
  { panelOpen, ports }: ResourceReadingsRequest & { ports: ResourceReadingsPorts<TSnapshot> },
  { refreshKey, withStatus }: { refreshKey?: string; withStatus?: boolean } = {},
): TSnapshot | null | ReadingStatus<TSnapshot> {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(previous => previous + 1), []);
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<TSnapshot | null>(null);
  const inFlight = useRef<Promise<TSnapshot | null> | null>(null);
  const failing = useRef<string | null>(null);
  useEffect(() => {
    const bridge = ports.getBridge();
    if (!bridge?.getResources) return undefined;
    const getResources = bridge.getResources.bind(bridge);
    const logger = ports.logger ?? createConsoleLogger({ prefix: "[resources]" });
    let active = true;
    let pending = false;
    let visibilityVersion = 0;
    let timer: number | undefined;

    /** Clear the scheduled read before hiding, refreshing or disposing this effect. */
    function clearTimer() {
      if (timer !== undefined) ports.clearTimer({ id: timer });
      timer = undefined;
    }

    /** Resolve failures locally: raw native/IPC messages may contain sensitive process details. */
    function readOnce() {
      return Promise.resolve().then(() => getResources({ panelOpen })).then((result) => {
        failing.current = null;
        return result;
      }).catch((error: unknown) => {
        if (!failing.current) {
          const label = describeErrorForLog({ err: error });
          const message = recordFailureCopy({
            error, operation: "resources.read", step: "Read resource usage", message: `Could not read resource usage (${label}).`,
          }, { reporter: ports.reporter });
          failing.current = message;
          logger.error({ message });
        }
        return null;
      });
    }

    const canPoll = () => active && !ports.document.hidden;

    /** Re-check visibility after awaiting another effect's read; never overlap IPC requests. */
    async function poll() {
      if (pending) return;
      pending = true;
      await inFlight.current;
      if (!canPoll()) { pending = false; return; }
      const version = visibilityVersion;
      const request = readOnce();
      inFlight.current = request;
      const next = await request;
      inFlight.current = null;
      pending = false;
      if (!canPoll()) return;
      const currentVisibility = version === visibilityVersion;
      if (currentVisibility) {
        setError(failing.current);
        if (next !== null) setSnapshot(next);
      }
      // Stale visibility retries immediately; a failed read has no sampler cadence.
      timer = ports.setTimer({ run: () => { void poll(); }, delay: currentVisibility ? (next?.pollIntervalMs ?? 5_000) : 0 });
    }

    /** A hidden document owns no timer. Returning to it asks main for a fresh/cached snapshot. */
    function visibilityChanged() {
      visibilityVersion++;
      clearTimer();
      if (!ports.document.hidden) void poll();
    }
    ports.document.addEventListener("visibilitychange", visibilityChanged);
    void poll();
    return () => {
      active = false;
      clearTimer();
      ports.document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [panelOpen, ports, refreshKey, attempt]);
  if (withStatus) return { snapshot, error, retry };
  return error === null ? snapshot : null;
}
