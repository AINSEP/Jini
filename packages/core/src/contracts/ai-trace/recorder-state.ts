import type { FailureRecord } from '../../failure-record.js';
import type { CaptureTextOptions } from './capture.js';
import type { BridgeCall } from './delegated-link.js';
import type { AiContentCapture, AiRunOutcome, AiTokenUsage, AiTraceRunStarted, AiTraceSink, AiTraceTotals } from './types.js';

type Totals = { -readonly [K in keyof AiTraceTotals]: AiTraceTotals[K] };

export type AgentEvent = Record<string, unknown>;

export interface OpenTurn {
  readonly toolKeys: Set<string>;
  readonly id: string;
  readonly index: number;
  readonly startedAt: number;
  // Text is only kept in `full` capture; other modes keep counts so a long run holds no transcript.
  output: string;
  outputChars: number;
  reasoning: string;
  reasoningChars: number;
  firstTokenAt: number | null;
  firstEventAt: number | null;
  ttftMs: number | null;
  stopReason: string | null;
  error: string | null;
  errorIsOutput?: boolean;
  errorCode: string | null;
  usage: AiTokenUsage | null;
  reportedCost: number | null;
}

export interface PendingTool {
  readonly bridgeToolUseId?: string;
  readonly delegatedToolUseId?: string;
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  readonly startedAt: number;
  readonly turnId: string;
  readonly order: number;
}

export interface AiTraceRecorderOptions {
  readonly provider?: string | null;
  readonly model?: string | null;
  /** Local session correlation. Exporters omit this field. */
  readonly sessionId?: string | null;
  /** Correlates the run with its host request while keeping the run's own trace and turn IDs. */
  readonly parentTrace?: AiTraceRunStarted['parentTrace'];
  readonly traceId?: string;
  readonly tags?: readonly string[];
  readonly capture?: AiContentCapture;
  readonly exactSecrets?: CaptureTextOptions['exactSecrets'];
  readonly maxCapturedChars?: number;
  readonly now?: () => number;
  /** Optional host price table; only consulted when the provider reported no cost. */
  readonly priceUsage?: (args: { model: string | null; usage: AiTokenUsage }) => number | null;
  /** A failing backend must never fail the run; the host decides whether to log it. */
  readonly onSinkError?: (error: unknown) => void;
}

export interface AiTraceRecorder {
  readonly traceId: string;
  start(args: { input?: string | null }): void;
  /** Supplies the prompt after `start` (hosts that learn it late); it rides the first model turn. */
  noteInput(args: { input: string }): void;
  observe(event: AgentEvent): void;
  /** A terminal fallback code fills a missing failure classification without changing the stream error. */
  finish(required: { outcome: AiRunOutcome }, optional?: { failure?: FailureRecord | undefined; error?: RunError; fallbackErrorCode?: string | null }): void;
}

/** Mutable state of one recorded run, shared by the helpers below. */
export interface RecorderCtx {
  sink: AiTraceSink;
  runId: string;
  agentId: string;
  options: AiTraceRecorderOptions;
  now: () => number;
  traceId: string;
  captureOptions: { mode: NonNullable<AiTraceRecorderOptions['capture']>; maxChars: AiTraceRecorderOptions['maxCapturedChars']; exactSecrets: AiTraceRecorderOptions['exactSecrets'] };
  pending: Map<string, PendingTool[]>;
  seenTools: Set<string>;
  attributedBridges: Set<string>;
  /** Bridge executions, for linking the CLI call that asked for each. */
  bridgeCalls: BridgeCall[];
  callOrder: number;
  /** Recorded bridge calls by id, with whether each failed, so the CLI's own report of one is not counted again. */
  // A wrapper can identify the bridge execution before the bridge result arrives.
  bridged: Map<string, boolean>;
  totals: Totals;
  model: string | null;
  turn: OpenTurn | null;
  requestedTurnId: string | null;
  lastBoundary: number;
  runInput: string | null;
  attempts?: { at: number; code: string }[];
  lastFailure?: FailureRecord;
  lastError: string | null;
  lastErrorCode: string | null;
  /** The last stream error's message is output (see `onError`), not something its source wrote. */
  lastErrorIsOutput?: boolean;
  /** The incident id of the last stream error; cleared once the run is producing work again. */
  lastErrorId?: string;
  // Set by the first `status: requesting`; streams without request boundaries keep usage-closes-turn.
  requestBounded: boolean;
  started: boolean;
  finished: boolean;
}

export type RunError = { message: string; code?: string | null } | null;

export function createRecorderCtx(
  { sink, runId, agentId }: { sink: AiTraceSink; runId: string; agentId: string },
  options: AiTraceRecorderOptions,
): RecorderCtx {
  const now = options.now ?? Date.now;
  const mode = options.capture ?? sink.capture ?? 'metadata';
  return {
    sink, runId, agentId, options, now,
    traceId: options.traceId ?? runId,
    captureOptions: { mode, maxChars: options.maxCapturedChars, exactSecrets: options.exactSecrets },
    pending: new Map<string, PendingTool[]>(),
    seenTools: new Set<string>(),
    attributedBridges: new Set<string>(),
    bridgeCalls: [],
    callOrder: 0,
    bridged: new Map<string, boolean>(),
    totals: { turns: 0, toolCalls: 0, toolErrors: 0, inputTokens: null, outputTokens: null, costUsd: null },
    model: options.model ?? null,
    turn: null,
    requestedTurnId: null,
    lastBoundary: now(),
    runInput: null,
    lastError: null,
    lastErrorCode: null,
    requestBounded: false,
    started: false,
    finished: false,
  };
}
