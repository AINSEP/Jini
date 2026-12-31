import type { ChatMessage } from "../index.js";
import type { RunProgress, RunRef, RunSettlement } from "./run-contracts.js";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

export interface AcceptedRunRequest {
  readonly agentId?: string;
  readonly contextRef: string;
}

export interface DurableLaunch {
  readonly run: DurableRun;
  readonly request: AcceptedRunRequest;
  /** Derived from committed ownership, never from the request envelope. */
  readonly liveChat?: { workspaceId: string; principalId: string; chatId: string };
}

export interface DurableRun extends RunRef {
  readonly workspaceId: string;
  readonly principalId: string | null;
  readonly engine: string;
  readonly message: ChatMessage;
  readonly request: AcceptedRunRequest;
  readonly transcript: readonly ChatMessage[];
  readonly recoveryCount: number;
  readonly recoveryDeadline: number | null;
  readonly attemptStartedAt: number;
  readonly lastProgressAt: number;
  readonly cancelReason: string | null;
  readonly sessionId: string | null;
  readonly sessionConfirmed: boolean;
  readonly child: { pid: number; startedAt: string } | null;
  readonly attemptBase: readonly AgentEvent[];
}

/** A run without its conversation transcript: what a fence, lock or tool guard reads. `message`
 * still carries the run's own saved events; only `load`/`accept`/`cancelPending` read every message. */
export type DurableRunHead = Omit<DurableRun, "transcript">;

/** Raw current-message projection. An absent messageJson means the cursor is unchanged. */
export interface DurableRunPoll {
  readonly cursor: string;
  readonly conversationId?: string;
  readonly messageJson?: string;
}

export interface DurableRunStore {
  /** Owner-scoped, unlocked poll. No transcript read or event parse; unchanged omits payloads. */
  poll?(required: { messageId: string; principalId: string; workspaceId: string }, optional: { cursor?: string }): Promise<DurableRunPoll | null>;
  /** `includeTranscriptEvents:false` omits prior assistant payloads, keeping current-run events
   * and user receipts that preserve queued inputs and folder references. Defaults to a full read. */
  load(required: { messageId: string }, optional: { includeTranscriptEvents?: boolean }): Promise<DurableRun | null>;
  /** Follow the current attempt by message id without loading its conversation. */
  head?(required: { messageId: string }, optional: { events?: boolean }): Promise<DurableRunHead | null>;
  /** Reads only this run's message and attempt rows; `load` when the transcript is needed.
   * Returns null if any supplied scope field differs. Callers that omit scope fields must check ownership themselves. */
  find(required: { runId: string; principalId?: string; workspaceId?: string; conversationId?: string }, optional: {}): Promise<DurableRunHead | null>;
  accept(required: RunRef & { principalId: string; workspaceId: string; request: AcceptedRunRequest; now: number }, optional: {}): Promise<DurableRun | null>;
  advance(required: { run: DurableRun; nextRunId: string; now: number; events: readonly AgentEvent[] }, optional: {}): Promise<boolean>;
  cancel(required: { runId: string; reason: string }, optional: {}): Promise<void>;
  cancelPending(required: RunRef & { principalId: string; workspaceId: string; now: number }, optional: {}): Promise<DurableRun | null>;
  captureSession(required: { runId: string; sessionId: string; confirmed?: boolean; child?: { pid: number; startedAt: string } }, optional: {}): Promise<boolean>;
  clearSession(required: { runId: string; sessionId: string }, optional: {}): Promise<void>;
  recoveryClock(required: { runId: string; now: number; active: boolean }, optional: {}): Promise<void>;
  guardTool(required: { runId: string; toolId: string; input: unknown; toolUseId?: string }, optional: {}): Promise<"allowed" | "unknown" | "stale">;
  completeTool(required: { runId: string; toolUseId: string; content: string }, optional: {}): Promise<void>;
}

export type RunProbe = "live" | "dead" | "uncertain";
export interface RecoveryPorts {
  readonly store: DurableRunStore;
  readonly now: () => number;
  readonly mintRunId: () => string;
  readonly probe: (required: DurableRun, optional: {}) => Promise<RunProbe>;
  readonly attach: (required: DurableRun, optional: {}) => void;
  readonly launch: (required: DurableLaunch, optional: {}) => Promise<void | "timed-out">;
  /** Save a launch-response diagnostic without declaring the uncertain attempt dead. Uses the
   * host's existing fenced ledger checkpoint; no new storage format or polling is required. */
  readonly checkpoint?: (required: RunProgress, optional: {}) => Promise<boolean>;
  readonly cancelAttempt: (required: DurableRun, optional: {}) => Promise<void>;
  readonly verifyChildDead: (required: { pid: number; startedAt: string }, optional: {}) => Promise<boolean>;
  readonly supportsNativeResume: (required: { agentId: string }, optional: {}) => boolean;
  readonly settle: (required: RunSettlement, optional: {}) => Promise<boolean>;
}

export type RecoveryTrigger = "boot" | "browser" | "stream" | "timeout" | "attempt-failed";
export type RecoveryResult = "gone" | "terminal" | "reattached" | "waiting" | "continued" | "superseded" | "finalized";
export interface DurableRecovery {
  recover(required: { messageId: string; trigger: RecoveryTrigger; expectedRunId?: string }, optional: {
    /** Fresh HTTP 200 from the owning watch's bounded probe, scoped to exactly that attempt. */
    liveRunId?: string;
  }): Promise<RecoveryResult>;
}

/** Host run-ID classification; never infer transport identity from an engine default. */
export type RunIdPolicy = (required: { runId: string }, optional?: {}) => boolean;
