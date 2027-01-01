/**
 * @module ai-trace/types
 *
 * Vendor-neutral AI-run trace contract: run → model turns → tool calls → outcome.
 *
 * Why a sibling port and not more `RunLifecycleEvent` variants: `TelemetrySink` is the
 * product-analytics port and its `data` is deliberately opaque so the engine never installs a
 * product's event schema. A trace is the opposite — a typed, hierarchical span tree that every
 * backend (Langfuse, Phoenix, Helicone, OTel GenAI) maps field-for-field. Widening the analytics
 * union would force every existing analytics sink to understand spans; a sibling port keeps both
 * contracts small and lets a host install either, both, or neither.
 *
 * Honesty rule: a field a provider stream cannot supply is `null`, never estimated in place.
 * Cost a host prices itself is marked `costSource: 'estimated'`.
 */
import type { TraceIds } from '../observability-module/trace-context.js';

/** How much prompt/response/tool text leaves the process. `off`: none; `metadata`: char counts only; `full`: redacted text. */
export type AiContentCapture = 'off' | 'metadata' | 'full';

/** Why a tool call failed — the split that tells "the model called it wrong" apart from "the tool broke". */
export type AiToolErrorClass = 'input_validation' | 'execution' | 'denied' | 'timeout';

/** Mirrors the run-wire stages without making the trace contract depend on a transport. */
export type AiToolInputFailureStage = 'invalid_envelope' | 'invalid_command_arguments';

export type AiRunOutcome = 'succeeded' | 'failed' | 'cancelled';

/** Captured text after the capture mode and redaction ran. `text` is present only in `full` mode.
 * `chars` counts UTF-16 code units; `bytes` is the UTF-8 size of the original text, kept even in
 * `metadata` mode so a sink can record payload weight without keeping the payload. */
export interface AiCapturedText {
  readonly chars: number;
  readonly bytes?: number;
  readonly text?: string;
  readonly truncated?: boolean;
  /** Per-category redaction counts (`{ email: 1 }`), so a reviewer sees what was stripped. */
  readonly redactions?: Readonly<Record<string, number>>;
}

/** Token counters; `null` means the provider did not report that counter, not zero. */
export interface AiTokenUsage {
  /** Provider-reported total. Its accounting can include tokens outside the input/output counters. */
  readonly totalTokens?: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly reasoningTokens: number | null;
}

export type AiCostSource = 'provider' | 'estimated';

export interface AiTraceRunStarted {
  readonly kind: 'run_started';
  readonly traceId: string;
  readonly runId: string;
  readonly at: number;
  readonly agentId: string;
  readonly provider: string | null;
  readonly model: string | null;
  /** Host conversation/chat id, so a backend can group runs into sessions. SQLite stores an alias and exports omit it. */
  readonly sessionId: string | null;
  readonly input: AiCapturedText | null;
  readonly tags: readonly string[];
  /** Host request trace and span identifiers for correlation. */
  readonly parentTrace?: TraceIds;
}

/** One explicit provider request, or a run-level window when the stream supplies no request boundaries. */
export interface AiTraceModelTurn {
  readonly kind: 'model_turn';
  readonly traceId: string;
  readonly turnId: string;
  readonly index: number;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly model: string | null;
  readonly input: AiCapturedText | null;
  readonly output: AiCapturedText | null;
  readonly reasoning: AiCapturedText | null;
  readonly usage: AiTokenUsage | null;
  readonly costUsd: number | null;
  readonly costSource: AiCostSource | null;
  readonly ttftMs: number | null;
  /** From the turn's start to its first thinking, text or tool event. A turn that thinks or calls a
   * tool before it writes shows signs of life long before `ttftMs`. Absent when nothing arrived. */
  readonly firstEventMs?: number | null;
  readonly stopReason: string | null;
  readonly error: string | null;
  /** `errorContent` follows the same capture policy as prompts. `error` is a safe label outside full
   * mode, unless the destination sets `keepsErrorText`: it is then the masked message, at most 512
   * characters. A message marked as output (`messageIsOutput`) stays a label. */
  readonly errorContent?: AiCapturedText | null;
  /** `error` quotes output, kept because capture is full. A narrower destination gets a label. */
  readonly errorIsOutput?: true;
  readonly errorCode?: string | null;
  /** Calls requested by this generation, including tools still pending when the turn closes. */
  readonly toolCallCount?: number;
}

export interface AiTraceToolCall {
  readonly kind: 'tool_call';
  readonly traceId: string;
  /** Request-scoped trace identity; provider ids may repeat on the next request. */
  readonly toolCallId: string;
  /** The model turn that requested the call. */
  /** Canonical bridge identity and its verified CLI echo reference. */
  readonly bridgeToolUseId?: string;
  readonly delegatedToolUseId?: string;
  /** Native child-thread identities and states observed on this tool result. */
  readonly childThreads?: readonly {
    readonly threadId: string;
    readonly status?: string;
    readonly nativeEventType?: string;
    readonly nativeEventText?: string;
  }[];
  readonly turnId: string;
  readonly name: string;
  readonly input: AiCapturedText | null;
  readonly output: AiCapturedText | null;
  readonly isError: boolean;
  readonly errorClass: AiToolErrorClass | null;
  /** A host incident reference echoed in a failed tool result, when present. */
  readonly errorId?: string;
  /** What the failed call's source said went wrong (`tool_result.errorMessage`), masked, for a
   * destination that sets `keepsErrorText`. The call's result is never here. */
  readonly errorText?: string;
  /** Which validation boundary failed, when reported rather than inferred from prose. */
  readonly failureStage?: AiToolInputFailureStage;
  readonly startedAt: number;
  /** Finalized without a tool result because the owning run ended. */
  readonly abandoned?: true;
  /** `null` when the run ended before the tool reported a result. */
  readonly endedAt: number | null;
  /** Images the result carried alongside its text, and the encoded inline bytes or saved image bytes.
   * Absent when the result carried none (or the stream did not report media). */
  readonly imageCount?: number;
  readonly imageBytes?: number;
}

/** Host-measured payload sizes the AI trace vocabulary cannot see: raw transport frames and the
 * persisted event JSON a chat turn holds after its last checkpoint. A sink stores them on the
 * turn row; a sink without that column ignores them. */
export interface AiTracePayloadSizes {
  readonly traceId: string;
  readonly turnId: string;
  readonly rawFrames?: number | null;
  readonly rawBytes?: number | null;
  readonly eventsJsonBytes?: number | null;
}

export interface AiTraceTotals {
  readonly turns: number;
  readonly toolCalls: number;
  readonly toolErrors: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly costUsd: number | null;
}

export interface AiTraceRunFinished {
  readonly kind: 'run_finished';
  readonly attempts?: readonly { attempt: number; at: number; code: string; recovered: boolean }[];
  readonly traceId: string;
  readonly at: number;
  readonly outcome: AiRunOutcome;
  readonly error: {
    readonly message: string; readonly code: string | null;
    readonly failure?: import('../../failure-record.js').FailureRecord; readonly content?: AiCapturedText | null;
    /** The incident id the error that ended the run was reported under, when it had one. */
    readonly errorId?: string;
    /** `message` quotes output, kept because capture is full. A narrower destination gets a label. */
    readonly messageIsOutput?: true;
  } | null;
  readonly totals: AiTraceTotals;
}

export type AiTraceEvent = AiTraceRunStarted | AiTraceModelTurn | AiTraceToolCall | AiTraceRunFinished;

/**
 * Backend port. `record` must not throw into the run (the recorder guards it anyway) and must not
 * block: adapters buffer and send in `flush`. Hosts call `shutdown` once on process exit.
 */
export interface AiTraceSink {
  /** Requested content policy. Absent means metadata; fan-out preserves each sink's policy. */
  readonly capture?: AiContentCapture;
  /** This destination saves error text: a failed turn, tool call or run reaches it with its masked
   * message whatever `capture` says, which governs prompts, replies and results. */
  readonly keepsErrorText?: boolean;
  record(event: AiTraceEvent): void;
  /** Close an already-open trace after the daemon recovered its terminal run. The historic trace
   * owns its counters; the supplied totals are not measurements of that previous process. */
  finishInterrupted?(event: AiTraceRunFinished): void;
  /** Fired once when the recorder opens a turn, before its completed model_turn event. */
  turnStarted?(input: { readonly traceId: string; readonly turnId: string }): void;
  /** Fired when a tool is asked for, before its result, with `endedAt: null`. The `tool_call` passed
   * to `record` later has the same id and replaces it, so only a sink that can update a row should
   * implement this. */
  toolStarted?(event: AiTraceToolCall): void;
  /** Host-measured sizes for an already-recorded turn. Optional: only a sink with a place for
   * them stores them, and a host calls it only when it measured something. */
  recordPayload?(input: AiTracePayloadSizes): void;
  flush?(): Promise<void>;
  shutdown?(): Promise<void>;
}
