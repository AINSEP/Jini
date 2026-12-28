import type { TranslateRunFrame } from "./ports.js";
import type { RunSettlement } from "../../core/durable-runs/run-contracts.js";
import { readSseFrames } from "../../core/run-events/entry.js";

import type { Checkpointer } from "./checkpointer.js";
import { interruptionEvents, type Watch } from "./watch-state.js";
import { releaseUnreadBody } from "../../core/durable-runs/run-finalizer.js";
import { collectRunTiming } from "./run-timing.js";

/**
 * @file Reads one events connection of a watched run. It owns the `events`, `retainedEvents`,
 * `frameCarry` and `failed` fields of the `Watch` it is given, sets `terminal` on an end frame,
 * releases the body of a response it will not read, and hands every other frame to the
 * checkpointer.
 */

/** What one connection came to, or (`unresolved`) what the bounded wait around it concluded. */
export type StreamResult = { kind: "ended"; status: RunSettlement["status"] } | { kind: "gone" } | { kind: "dropped" } | { kind: "unresolved" };

export interface StreamReader {
  /** Rejects when the daemon request or the body fails; the caller treats that as a dropped stream. */
  read(required: { watch: Watch }, optional?: {}): Promise<StreamResult>;
}

export interface StreamReaderPorts {
  readonly checkpointer: Checkpointer;
  readonly translateRunFrame: TranslateRunFrame;
  /** Reconnect from the last applied frame instead of replaying the whole run. */
  readonly resumeFromCursor: boolean;
  /** Add this attempt's timing summary to the saved events. */
  readonly runTiming: boolean;
}

function applyStreamFrame(
  { checkpointer, translateRunFrame, watch, frame }: Pick<StreamReaderPorts, "checkpointer" | "translateRunFrame"> & { watch: Watch; frame: { event: string; data: string } },
  _optional = {},
): StreamResult | undefined {
  const outcome = translateRunFrame({ kind: frame.event, raw: frame.data }, { carry: watch.frameCarry });
  const summary = watch.timingCollector?.observe({ kind: frame.event, raw: frame.data, event: outcome.events[0] });
  watch.events.push(...outcome.events);
  // A protocol error overrides a later success, but cancellation keeps its own outcome.
  if (outcome.error) watch.failed = true;
  if (outcome.terminal) {
    if (summary) watch.timing = summary;
    watch.terminal = true;
    return { kind: "ended", status: watch.failed && outcome.terminal === "succeeded" ? "failed" : outcome.terminal };
  }
  checkpointer.onFrame({ watch });
  return undefined;
}

/** A connection with no resume position replays from event 0, so what an earlier one collected is
 *  discarded rather than doubled. */
function startReplay({ watch, runTiming }: { watch: Watch; runTiming: boolean }): void {
  watch.retainedEvents = [...interruptionEvents({ watch })];
  watch.events = [...watch.attemptBase];
  watch.frameCarry = {};
  watch.failed = false;
  watch.timingCollector = runTiming ? collectRunTiming(watch) : undefined;
}

/** A response with no events to read. A missing stream still needs a status probe before recovery
 *  can conclude liveness. A refused resume position (400 invalid, 409 no longer held) is forgotten,
 *  so the next connection replays from the start instead of failing the same way. */
function unreadable({ watch, response }: { watch: Watch; response: Response }): StreamResult {
  releaseUnreadBody({ response });
  if (response.status === 404) return { kind: "gone" };
  if (response.status === 400 || response.status === 409) watch.replayCursor = undefined;
  return { kind: "dropped" };
}

/** Reads one connection to the end. The daemon replays from event 0 on every connection, so the
 *  events collected by an earlier, dropped connection are discarded rather than doubled. With
 *  `resumeFromCursor`, a reconnect instead asks for the frames after the last one applied and keeps
 *  what is already collected. */
async function readStream({ ports, watch }: { ports: StreamReaderPorts; watch: Watch }, _optional = {}): Promise<StreamResult> {
  const signal = watch.abortStream.signal;
  const afterCursor = watch.replayCursor;
  const response = await watch.daemon.openEvents(
    { runId: watch.runId, principalId: watch.principalId },
    { signal, ...(afterCursor ? { afterCursor } : {}) },
  );
  if (signal.aborted) {
    // The stream was already aborted; body cancellation is best-effort cleanup.
    releaseUnreadBody({ response });
    return { kind: "dropped" };
  }
  if (!response.ok || !response.body) return unreadable({ watch, response });
  if (!afterCursor) startReplay({ watch, runTiming: ports.runTiming });
  // Cancel the reader as well as HTTP when a bounded resolution settles the row. Fakes may
  // ignore the request signal; late frames must not change a settled watch's checkpoint.
  const frames = readSseFrames({ body: response.body.pipeThrough(new TransformStream(), { signal }) }, { includeCursor: ports.resumeFromCursor });
  for await (const frame of frames) {
    if (signal.aborted) return { kind: "dropped" };
    const result = applyStreamFrame({ ...ports, watch, frame });
    // A frame without a position clears it: the next connection then replays instead of doubling.
    watch.replayCursor = frame.cursor;
    if (result) return result;
  }
  return { kind: "dropped" };
}

/** @complexity O(1) to build; a read costs O(frame bytes) plus what the checkpointer documents. */
export function createStreamReader(ports: StreamReaderPorts, _optional = {}): StreamReader {
  return { read: ({ watch }, _options = {}) => readStream({ ports, watch }) };
}
