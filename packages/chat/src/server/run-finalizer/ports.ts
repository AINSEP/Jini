import type { ChatRunLedger } from "../../core/durable-runs/ledger-contracts.js";
import type { DurableLaunch } from "../../core/durable-runs/ports.js";
import type { RunFrameCarry, RunFrameOutcome } from "../../core/run-events/entry.js";

export type RunFinalizerLedger = Pick<ChatRunLedger, "checkpoint" | "settle" | "reconcileInterrupted" | "durable">;

export interface RunDaemonRequest {
  readonly runId: string;
  readonly principalId: string;
}

/** The host owns endpoint selection, authentication and replay from event zero. */
export interface RunDaemonClient {
  /** `afterCursor` is passed only when the finalizer's `resumeFromCursor` option is on: the client
   * then asks for the frames after that position. */
  openEvents(required: RunDaemonRequest, optional?: { signal?: AbortSignal; afterCursor?: string }): Promise<Response>;
  runStatus(required: RunDaemonRequest, optional?: { signal?: AbortSignal }): Promise<number | null>;
  launch?(required: DurableLaunch, optional: {}): Promise<void>;
  cancel?(required: RunDaemonRequest, optional: {}): Promise<void>;
  release?(required: RunDaemonRequest, optional?: {}): void;
}

export type TranslateRunFrame = (
  required: { kind: string; raw: string },
  optional?: { carry?: RunFrameCarry },
) => RunFrameOutcome;
