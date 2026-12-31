import { fromThrown, type FailureRecord } from '../../failure-record.js';
import { keepTextStart } from '../../redaction-cut.js';
import { isIncidentId, UNAVAILABLE_ERROR_ID } from '../../errors/reporter.js';
/**
 * @module ai-trace/recorder
 *
 * Turns the normalized agent-event stream into {@link AiTraceEvent}s. Every provider path in the
 * runtime already converges on one vocabulary before the daemon sees it — `status` (model),
 * `text_delta`, `thinking_delta`, `tool_use`, `tool_result`, `usage`, `turn_end`, `error`, `end`
 * — emitted by `claude-stream`, `qoder-stream`, `json-event-stream` (Codex,
 * OpenCode, Cursor, Kimi), the ACP session (Gemini/Codex/Hermes over ACP) and
 * `runProviderToolTurn` (OpenAI/Anthropic/Azure/Google HTTP). Tapping that one vocabulary is
 * what makes tracing provider-agnostic: no per-vendor code lives here.
 *
 * A model turn follows explicit request boundaries (`status: requesting`, `end`) when the stream has them;
 * otherwise each usage report closes one turn (CLI per-step or per-run usage).
 * Within a request, usage reports are snapshots, not boundaries: a final frame can contain usage AND more text.
 * HTTP tool-turn produces one turn per call; CLIs that report once per run (Claude Code `result`) produce one turn per run with all its tool calls — the granularity the provider gave,
 * not a guess.
 */
import { captureText, ERROR_TEXT_LIMIT, stringifyForCapture, type CaptureTextOptions } from './capture.js';
import { mediaSummary } from './recorder-media.js';
export { traceImageBytes } from './recorder-media.js';
import { classifyToolError, readToolInputFailureStage } from './classify.js';
import { bridgeKey, bridgeLink, countTool, inputKey, turnToolKey, type BridgeCall } from './delegated-link.js';
import { addNullable, normalizeAiUsage } from './usage.js';
import { reportError } from './sinks.js';
import { toolIncidentEcho } from './tool-incident-echo.js';
import type { AiCapturedText, AiContentCapture, AiCostSource, AiRunOutcome, AiTokenUsage, AiToolErrorClass, AiTraceEvent, AiTraceRunStarted, AiTraceSink, AiTraceTotals } from './types.js';

type Totals = { -readonly [K in keyof AiTraceTotals]: AiTraceTotals[K] };

type AgentEvent = Record<string, unknown>;

interface OpenTurn {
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

interface PendingTool {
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

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Mutable state of one recorded run, shared by the helpers below. */
interface RecorderCtx {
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

type RunError = { message: string; code?: string | null } | null;

function capture({ c, text }: { c: RecorderCtx; text: string | null | undefined }) {
  return captureText({ text }, c.captureOptions);
}

/** Error text is not captured content: a destination that keeps it gets it masked at every capture
 * level. Pass only what a source said was an error message, never output. `null` when no
 * destination keeps it, or there is no text. */
function keptErrorText(c: RecorderCtx, { text }: { text: string | null | undefined }): string | null {
  if (c.sink.keepsErrorText !== true || !text) return null;
  // Mask first, so the cut cannot break a secret into a shape the patterns miss.
  const masked = captureText({ text }, { ...c.captureOptions, mode: 'full' })?.text;
  return masked ? keepTextStart({ text: masked, max: ERROR_TEXT_LIMIT }) : null;
}

/** Streamed text: `full` redacts the kept text; other modes report the count without having kept it. */
function captureStreamed({ c, text, chars }: { c: RecorderCtx; text: string; chars: number }) {
  if (chars === 0 || c.captureOptions.mode === 'off') return null;
  return c.captureOptions.mode === 'full' ? capture({ c, text }) : { chars };
}

function record(c: RecorderCtx, event: AiTraceEvent): void {
  try {
    c.sink.record(event);
  } catch (error) {
    reportError({ error, onError: c.options.onSinkError });
  }
}

function startRun(c: RecorderCtx, { input = null }: { input?: string | null }): void {
  if (c.started) return;
  c.started = true;
  c.runInput = input;
  c.lastBoundary = c.now();
  const { options } = c;
  record(c, { kind: 'run_started', traceId: c.traceId, runId: c.runId, at: c.lastBoundary, agentId: c.agentId,
    provider: options.provider ?? null, model: c.model, sessionId: options.sessionId ?? null,
    input: capture({ c, text: input }), tags: options.tags ?? [],
    ...(options.parentTrace === undefined ? {} : { parentTrace: options.parentTrace }) });
}

function noteRunInput(c: RecorderCtx, { input }: { input: string }): void {
  if (c.totals.turns === 0) c.runInput = input;
}

function announceTurn(c: RecorderCtx): string {
  const turnId = `${c.traceId}:turn:${c.totals.turns}`;
  try {
    c.sink.turnStarted?.({ traceId: c.traceId, turnId });
  } catch (error) {
    reportError({ error, onError: c.options.onSinkError });
  }
  return turnId;
}

function ensureTurn(c: RecorderCtx): OpenTurn {
  if (!c.started) startRun(c, {});
  if (c.turn) return c.turn;
  const id = c.requestedTurnId ?? announceTurn(c);
  c.requestedTurnId = null;
  c.turn = { toolKeys: new Set(), id, index: c.totals.turns, startedAt: c.lastBoundary, output: '', outputChars: 0, reasoning: '', reasoningChars: 0, firstTokenAt: null, firstEventAt: null, ttftMs: null, stopReason: null, error: null, errorCode: null, usage: null, reportedCost: null };
  return c.turn;
}

function resolveCost({ c, usage, reported }: { c: RecorderCtx; usage: AiTokenUsage | null; reported: unknown }, _optional = {}): { costUsd: number | null; costSource: AiCostSource | null } {
  const provided = num(reported);
  if (provided !== null) return { costUsd: provided, costSource: 'provider' };
  let estimated: number | null = null;
  try {
    estimated = usage && c.options.priceUsage ? num(c.options.priceUsage({ model: c.model, usage })) : null;
  } catch (error) {
    reportError({ error, onError: c.options.onSinkError });
  }
  return estimated === null ? { costUsd: null, costSource: null } : { costUsd: estimated, costSource: 'estimated' };
}

function addToTotals({ c, usage, costUsd }: {
  c: RecorderCtx;
  usage: AiTokenUsage | null;
  costUsd: number | null;
}): void {
  const { totals } = c;
  totals.turns += 1;
  totals.inputTokens = addNullable({ a: totals.inputTokens, b: usage?.inputTokens ?? null });
  totals.outputTokens = addNullable({ a: totals.outputTokens, b: usage?.outputTokens ?? null });
  totals.costUsd = addNullable({ a: totals.costUsd, b: costUsd });
}

function ttftOf(open: OpenTurn): number | null {
  if (open.ttftMs !== null) return open.ttftMs;
  return open.firstTokenAt === null ? null : open.firstTokenAt - open.startedAt;
}

/** No key at all when nothing arrived, so the field stays optional for every receiver. */
function firstEventOf(open: OpenTurn): { firstEventMs?: number } {
  return open.firstEventAt === null ? {} : { firstEventMs: open.firstEventAt - open.startedAt };
}

/** Marks the open turn's first sign of life; later events leave the first time in place. */
function seeActivity(c: RecorderCtx): OpenTurn {
  const open = ensureTurn(c);
  open.firstEventAt ??= c.now();
  return open;
}

/** Snapshots replace reported fields and retain omitted counters; they are never summed within a request. */
function updateUsage(c: RecorderCtx, { event }: { event: AgentEvent }): void {
  const open = ensureTurn(c);
  const usage = normalizeAiUsage({ usage: event.usage });
  if (usage) {
    const merged = { ...open.usage, ...usage };
    for (const key of Object.keys(usage) as Array<keyof AiTokenUsage>) {
      if (key !== 'totalTokens') merged[key] ??= open.usage?.[key] ?? null;
    }
    open.usage = merged;
  }
  open.reportedCost = num(event.costUsd) ?? open.reportedCost;
  open.stopReason = str(event.stopReason) ?? open.stopReason;
}

/** Codes are bounded labels, never arbitrary error prose or a redacted credential. */
function safeCode(c: RecorderCtx, { code }: { code: string | null }): string | null {
  if (!code) return null;
  const captured = captureText({ text: code }, { ...c.captureOptions, mode: 'full', maxChars: 64 });
  if (captured?.redactions || captured?.truncated) return null;
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(code) ? code : null;
}

/** Output is kept only as captured content, flagged; elsewhere the label stands in for it. */
function turnError(c: RecorderCtx, { open, errorContent }: { open: NonNullable<RecorderCtx['turn']>; errorContent: AiCapturedText | null }): { error: string | null; errorIsOutput?: true } {
  if (open.error === null) return { error: null };
  const captured = errorContent?.text;
  if (open.errorIsOutput !== true) return { error: captured ?? keptErrorText(c, { text: open.error }) ?? 'model_error' };
  return captured === undefined ? { error: 'model_error' } : { error: captured, errorIsOutput: true };
}

function closeTurn(c: RecorderCtx): void {
  if (!c.turn) return;
  const open = c.turn;
  const endedAt = c.now();
  // A CLI echo can arrive after usage closed the turn that ran the bridge.
  for (const key of open.toolKeys) {
    if (!key.startsWith('bridge:')) continue;
    if (c.attributedBridges.has(key)) open.toolKeys.delete(key);
    else c.attributedBridges.add(key);
  }
  const usage = open.usage;
  const { costUsd, costSource } = resolveCost({ c, usage, reported: open.reportedCost });
  const errorContent = capture({ c, text: open.error });
  record(c, { kind: 'model_turn', traceId: c.traceId, turnId: open.id, toolCallCount: open.toolKeys.size, index: open.index, startedAt: open.startedAt, endedAt, model: c.model, input: open.index === 0 ? capture({ c, text: c.runInput }) : null, output: captureStreamed({ c, text: open.output, chars: open.outputChars }), reasoning: captureStreamed({ c, text: open.reasoning, chars: open.reasoningChars }), usage, costUsd, costSource, ttftMs: ttftOf(open), ...firstEventOf(open), stopReason: open.stopReason, ...turnError(c, { open, errorContent }), errorContent, errorCode: safeCode(c, { code: open.errorCode }) });
  addToTotals({ c, usage, costUsd });
  c.turn = null;
  c.lastBoundary = endedAt;
}

/** Only what the call's source marked as an error message. A failed call's result is still its
 * output, saved only as captured content. */
function toolErrorEvidence(c: RecorderCtx, { errorMessage, content, isError }: {
  errorMessage?: string | null; content: string | null; isError: boolean;
}): { errorId?: string; errorText?: string } {
  if (!isError) return {};
  const { errorId, diagnostic } = toolIncidentEcho({ errorMessage, content }, c.captureOptions);
  const errorText = keptErrorText(c, { text: diagnostic });
  return { ...(errorId === undefined ? {} : { errorId }), ...(errorText === null ? {} : { errorText }) };
}

// Keep the terminal marker separate from tool success and failure.
function abandonedEvidence({ abandoned }: { abandoned?: true }): { abandoned?: true } {
  return abandoned === true ? { abandoned } : {};
}

function toolChildThreads(c: RecorderCtx, value: unknown): Pick<Extract<AiTraceEvent, { kind: 'tool_call' }>, 'childThreads'> {
  if (!Array.isArray(value)) return {};
  const childThreads = value.slice(0, 32).flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    const { threadId, status } = entry as { threadId?: unknown; status?: unknown };
    const safeId = safeCode(c, { code: str(threadId) });
    if (!safeId || !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(safeId)) return [];
    return [{ threadId: safeId, ...(typeof status === 'string' && /^[a-z_]{1,24}$/.test(status) ? { status } : {}) }];
  });
  return childThreads.length === 0 ? {} : { childThreads };
}

function toolCallEvent(c: RecorderCtx, { tool, result }: { tool: PendingTool; result: { content: string | null; errorMessage?: string | null; isError: boolean; endedAt: number | null; failureStage?: unknown; media?: unknown; childThreads?: unknown; abandoned?: true } }): Extract<AiTraceEvent, { kind: 'tool_call' }> {
  const content = result.content ?? '';
  const failureStage = result.isError ? readToolInputFailureStage({ stage: result.failureStage, name: tool.name, content }) : undefined;
  let errorClass: AiToolErrorClass | null = null;
  if (result.isError) errorClass = failureStage ? 'input_validation' : classifyToolError({ content });
  const media = mediaSummary({ media: result.media });
  return { kind: 'tool_call', traceId: c.traceId, toolCallId: tool.id, turnId: tool.turnId,
    ...abandonedEvidence(result), ...toolChildThreads(c, result.childThreads),
    ...(tool.bridgeToolUseId ? { bridgeToolUseId: tool.bridgeToolUseId } : {}),
    ...(tool.delegatedToolUseId ? { delegatedToolUseId: tool.delegatedToolUseId } : {}), name: tool.name, input: capture({ c, text: stringifyForCapture({ value: tool.input }) }), output: capture({ c, text: result.content }), isError: result.isError, errorClass, ...toolErrorEvidence(c, result), ...(failureStage ? { failureStage } : {}), startedAt: tool.startedAt, endedAt: result.endedAt, ...media };
}

function emitTool(c: RecorderCtx, args: Parameters<typeof toolCallEvent>[1]): void {
  countTool(c, { tool: args.tool, isError: args.result.isError });
  record(c, toolCallEvent(c, args));
}

// A call waiting on a person would be absent until answered; the final event replaces this one.
function announceTool(c: RecorderCtx, { tool }: { tool: PendingTool }): void {
  try { c.sink.toolStarted?.(toolCallEvent(c, { tool, result: { content: null, isError: false, endedAt: null } })); }
  catch (error) { reportError({ error, onError: c.options.onSinkError }); }
}

function onStatus(c: RecorderCtx, event: AgentEvent): void {
  if (event.label === 'requesting') {
    if (!c.started) startRun(c, {});
    c.requestBounded = true;
    closeTurn(c);
    // Every HTTP request already emits this status, including tool-only follow-up requests.
    // Its turn (opened lazily by the first event) stays open through usage and delayed
    // tool_use emission until the next boundary.
    c.lastBoundary = c.now();
    // Sample the request immediately, even if the first token takes several timer ticks.
    c.requestedTurnId = announceTurn(c);
  }
  // OpenCode starting_model describes the requested model. Observed metadata can arrive later or be absent.
  if (c.agentId !== 'opencode' || event.label !== 'starting_model') c.model = str(event.model) ?? c.model;
  const ttft = num(event.ttftMs);
  if (ttft !== null) ensureTurn(c).ttftMs = ttft;
}

function onTextDelta(c: RecorderCtx, event: AgentEvent): void {
  const open = ensureTurn(c);
  const delta = typeof event.delta === 'string' ? event.delta : '';
  open.outputChars += delta.length;
  if (c.captureOptions.mode === 'full') open.output += delta;
  open.firstTokenAt ??= c.now();
  open.firstEventAt ??= open.firstTokenAt;
}

function onThinkingDelta(c: RecorderCtx, event: AgentEvent): void {
  const open = seeActivity(c);
  const delta = typeof event.delta === 'string' ? event.delta : '';
  open.reasoningChars += delta.length;
  if (c.captureOptions.mode === 'full') open.reasoning += delta;
}

function toolLinks(c: RecorderCtx, event: AgentEvent, id: string): Pick<PendingTool, 'bridgeToolUseId' | 'delegatedToolUseId'> {
  const bridgeToolUseId = event.toolOrigin === 'bridge' ? safeCode(c, { code: id }) : null;
  const delegatedToolUseId = safeCode(c, { code: str(event.delegatedToolUseId) });
  return {
    ...(bridgeToolUseId ? { bridgeToolUseId } : {}),
    ...(delegatedToolUseId ? { delegatedToolUseId } : {}),
  };
}

function onToolUse(c: RecorderCtx, event: AgentEvent): void {
  const id = str(event.id);
  if (!id) return;
  const turnId = seeActivity(c).id;
  const scopedId = `${turnId}:tool:${id}`;
  if (c.seenTools.has(scopedId)) return;
  c.seenTools.add(scopedId);
  // HTTP adapters report usage while streaming and emit tool_use only after the stream ends,
  // so usage leaves this request open until its delayed calls have been attributed.
  const tools = c.pending.get(id) ?? [];
  const tool = { id: scopedId, name: str(event.name) ?? 'unknown', input: event.input, startedAt: c.now(), turnId, order: c.callOrder++, ...toolLinks(c, event, id) };
  if (tool.bridgeToolUseId) c.bridgeCalls.push({ id: tool.bridgeToolUseId, name: tool.name, inputKey: inputKey({ input: tool.input }), order: tool.order, claimed: false });
  ensureTurn(c).toolKeys.add(turnToolKey(tool));
  tools.push(tool);
  c.pending.set(id, tools);
  announceTool(c, { tool });
}

function linkToolResult(c: RecorderCtx, { tool, link }: { tool: PendingTool; link: string | null }): PendingTool {
  if (link === null || bridgeKey(tool) !== undefined) return tool;
  const linked = { ...tool, delegatedToolUseId: link };
  if (c.turn?.id === tool.turnId) {
    // A result without a matching request must not add a call to this generation.
    if (c.turn.toolKeys.delete(turnToolKey(tool))) c.turn.toolKeys.add(turnToolKey(linked));
  }
  return linked;
}

function onToolResult(c: RecorderCtx, event: AgentEvent): void {
  const id = str(event.toolUseId) ?? 'unknown';
  const tools = c.pending.get(id);
  const tool = tools?.shift() ?? { id: `${ensureTurn(c).id}:tool:${id}`, name: 'unknown', input: null, startedAt: c.now(), turnId: ensureTurn(c).id, order: c.callOrder++ };
  if (!tools?.length) c.pending.delete(id);
  // Some CLI streams name the bridge call only on the result.
  const link = safeCode(c, { code: str(event.delegatedToolUseId) });
  const linked = linkToolResult(c, { tool, link: bridgeLink({ calls: c.bridgeCalls, tool, link, isError: event.isError === true }) });
  emitTool(c, { tool: linked, result: { content: typeof event.content === 'string' ? event.content : null, errorMessage: str(event.errorMessage), isError: event.isError === true, endedAt: c.now(), failureStage: event.failureStage, media: event.media, childThreads: event.childThreads } });
}

// CLI streams (OpenCode step_finish, pi-rpc turn_end, ...) report per-step usage with no request
// boundary: each report still closes its own turn so totals sum steps instead of keeping the last.
function onUsage(c: RecorderCtx, event: AgentEvent): void {
  updateUsage(c, { event });
  if (!c.requestBounded) closeTurn(c);
}

// Boundaries close only existing work: opening a turn for a final stop signal would record
// an empty phantom model call. CLI turn_end is a control signal; usage may follow it.
function onTurnEnd(c: RecorderCtx, event: AgentEvent): void {
  if (c.turn) c.turn.stopReason = str(event.stopReason);
}

function onEnd(c: RecorderCtx, event: AgentEvent): void {
  if (c.turn) c.turn.stopReason ??= str(event.reason);
  closeTurn(c);
}

/** The id comes from whoever emitted the event, so anything but a real incident id is dropped. */
function rememberIncidentId(c: RecorderCtx, id: string | null): void {
  if (id !== null && id !== UNAVAILABLE_ERROR_ID && isIncidentId(id)) c.lastErrorId = id;
  else delete c.lastErrorId;
}

function onError(c: RecorderCtx, event: AgentEvent): void {
  if (event.failure) c.lastFailure = fromThrown({ error: event.failure }, { runId: c.runId });
  else delete c.lastFailure;
  c.lastError = str(event.message) ?? 'error';
  c.lastErrorCode = str(event.code);
  const code = safeCode(c, { code: c.lastFailure?.code ?? c.lastErrorCode }) ?? 'run_error';
  (c.attempts ??= []).push({ at: c.now(), code });
  rememberIncidentId(c, str(event.requestId));
  // Model output, a raw response body or process output: saved only under full capture.
  c.lastErrorIsOutput = event.messageIsOutput === true;
  const open = ensureTurn(c);
  open.errorIsOutput = c.lastErrorIsOutput;
  open.error = c.lastError;
  open.errorCode = c.lastErrorCode;
}

const eventHandlers: Readonly<Record<string, (c: RecorderCtx, event: AgentEvent) => void>> = {
  status: onStatus,
  live_chat_status: (c, event) => {
    if (event.state === 'awake') c.model = str(event.model) ?? c.model;
  },
  text_delta: onTextDelta,
  thinking_start: seeActivity,
  thinking_delta: onThinkingDelta,
  tool_input_delta: seeActivity,
  tool_use: onToolUse,
  tool_result: onToolResult,
  usage: onUsage,
  turn_end: onTurnEnd,
  end: onEnd,
  error: onError,
};

/** New model work after an error means the run got past it. */
const RECOVERY_EVENTS: ReadonlySet<string> = new Set(['text_delta', 'thinking_delta', 'tool_use']);

function observeEvent(c: RecorderCtx, event: AgentEvent): void {
  if (c.finished) return;
  if (c.lastError !== null && RECOVERY_EVENTS.has(String(event.type))) clearFailure(c);
  eventHandlers[String(event.type)]?.(c, event);
}

/** Tools still pending when the run ends are reported with `endedAt: null`, never dropped. */
function flushOpenWork(c: RecorderCtx): void {
  if (c.turn) closeTurn(c);
  for (const tools of c.pending.values()) {
    for (const tool of tools) {
      const linked = linkToolResult(c, { tool, link: bridgeLink({ calls: c.bridgeCalls, tool, link: null, isError: undefined }) });
      emitTool(c, { tool: linked, result: { content: null, isError: false, endedAt: null, abandoned: true } });
    }
  }
  c.pending.clear();
}

function runError(c: RecorderCtx, { outcome, error }: { outcome: AiRunOutcome; error: RunError }): Extract<AiTraceEvent, { kind: 'run_finished' }>['error'] {
  const message = error?.message ?? (outcome === 'failed' ? c.lastError : null);
  if (!message) return null;
  const content = capture({ c, text: message });
  const isOutput = error?.message === undefined && c.lastErrorIsOutput === true;
  return { ...runMessage(c, { message, isOutput, content }), code: safeCode(c, { code: error?.code ?? c.lastErrorCode }), content };
}

/** As `turnError`, for the run's own message. */
function runMessage(c: RecorderCtx, { message, isOutput, content }: { message: string; isOutput: boolean; content: AiCapturedText | null }): { message: string; messageIsOutput?: true } {
  const captured = content?.text;
  if (!isOutput) return { message: captured ?? keptErrorText(c, { text: message }) ?? 'run_error' };
  return captured === undefined ? { message: 'run_error' } : { message: captured, messageIsOutput: true };
}

/** Keep the captured error and its redaction policy. An exit without a stream error
 * has no source message or model turn to manufacture. */
function terminalError(c: RecorderCtx, { outcome, error, fallbackErrorCode }: {
  outcome: AiRunOutcome; error: RunError; fallbackErrorCode: string | null;
}): ReturnType<typeof runError> {
  const failure = runError(c, { outcome, error });
  if (outcome !== 'failed' || failure?.code || !fallbackErrorCode) return failure;
  const code = safeCode(c, { code: fallbackErrorCode });
  if (!code) return failure;
  return failure ? { ...failure, code } : { message: 'run_error', content: null, code };
}

/** A failure's own facts are kept at every capture level and its message like any error text.
 * The stderr tail is process output, so it needs full capture. */
function capturedFailure(c: RecorderCtx, evidence: FailureRecord | undefined): FailureRecord | undefined {
  if (!evidence) return undefined;
  const safe = fromThrown({ error: evidence }, { exactSecrets: c.options.exactSecrets, runId: c.runId });
  const { vendorMessage, stderrTail, nativeEventText, ...metadata } = safe;
  const full = c.captureOptions.mode === 'full';
  const errorText = full ? (text: string | undefined) => capture({ c, text })?.text : (text: string | undefined) => failureText(c, text);
  const message = errorText(vendorMessage);
  const tail = full ? capture({ c, text: stderrTail })?.text : undefined;
  const nativeText = errorText(nativeEventText);
  return { ...metadata, ...(message && { vendorMessage: message }), ...(tail && { stderrTail: tail }), ...(nativeText && { nativeEventText: nativeText }) };
}

function failureText(c: RecorderCtx, vendorMessage: string | undefined): string | null {
  // An output message is also in that failure's `vendorMessage`.
  return c.lastErrorIsOutput === true ? null : keptErrorText(c, { text: vendorMessage });
}

/** The id names the stream error that ended the run, so a caller's own `error` takes none. */
function withIncidentId(c: RecorderCtx, result: ReturnType<typeof traceError>, { outcome, error }: { outcome: AiRunOutcome; error: RunError }): ReturnType<typeof traceError> {
  if (outcome !== 'failed' || error !== null || result === null || c.lastErrorId === undefined) return result;
  return { ...result, errorId: c.lastErrorId };
}

function traceError(c: RecorderCtx, terminal: ReturnType<typeof terminalError>, evidence: FailureRecord | undefined) {
  if (!evidence) return terminal;
  // An output message is also in the failure's `vendorMessage`, so the flag has to cover that too.
  const quotesOutput = c.lastErrorIsOutput === true && evidence.vendorMessage !== undefined;
  return {
    ...terminal, ...(quotesOutput && { messageIsOutput: true as const }),
    // Never the stderr tail: it is process output, and a message is kept where output is not.
    message: terminal?.message ?? evidence.vendorMessage ?? evidence.code,
    code: safeCode(c, { code: evidence.code }), content: terminal?.content ?? null, failure: evidence,
  };
}

/** A run that only its failure record explains: that record's own message, where errors are kept. */
function withFailureText(c: RecorderCtx, terminal: ReturnType<typeof terminalError>, failure: FailureRecord | undefined): ReturnType<typeof terminalError> {
  // An output message is also in that failure's `vendorMessage`.
  if (c.lastErrorIsOutput || (terminal !== null && terminal.message !== 'run_error')) return terminal;
  const message = keptErrorText(c, { text: failure?.vendorMessage });
  if (message === null) return terminal;
  const unexplained = terminal ?? { code: safeCode(c, { code: failure?.code ?? null }), content: null };
  return { ...unexplained, message };
}

function clearFailure(c: RecorderCtx): void {
  delete c.lastFailure;
  delete c.lastErrorId;
  delete c.lastErrorIsOutput;
  c.lastError = null;
  c.lastErrorCode = null;
}

function distinctFailure(c: RecorderCtx, failure: FailureRecord | undefined) {
  const previous = c.lastFailure?.code ?? c.lastErrorCode;
  if (!failure || !previous || failure.code === previous) return false;
  // A process exit can refine the same generic stream failure.
  return previous !== 'AGENT_EXECUTION_FAILED' || !failure.code.startsWith('AGENT_EXIT_');
}

function attemptHistory(c: RecorderCtx, outcome: AiRunOutcome, code: string | null | undefined, at: number) {
  const attempts = c.attempts ?? [];
  const failed = outcome === 'failed' && code !== 'RUN_INTERRUPTED';
  if (!attempts.length && (!code || code.startsWith('AGENT_EXIT_'))) return {};
  if (failed && c.lastError === null) attempts.push({ at, code: code ?? 'run_error' });
  if (!attempts.length) return {};
  return { attempts: attempts.map((item, index) => ({
    ...item, code: failed && index === attempts.length - 1 ? code ?? item.code : item.code, attempt: index + 1, recovered: index !== attempts.length - 1 || !failed,
  })) };
}

function finalError(c: RecorderCtx, outcome: AiRunOutcome, terminal: ReturnType<typeof terminalError>, failure: FailureRecord | undefined) {
  if (outcome !== 'failed') return terminal;
  return traceError(c, withFailureText(c, terminal, failure), capturedFailure(c, failure));
}

function finishRun({ c, outcome }: { c: RecorderCtx; outcome: AiRunOutcome }, { error = null, fallbackErrorCode = null, failure }: { failure?: FailureRecord | undefined; error?: RunError; fallbackErrorCode?: string | null } = {}): void {
  if (c.finished) return;
  if (!c.started) startRun(c, {});
  flushOpenWork(c);
  c.finished = true;
  if (error || distinctFailure(c, failure)) clearFailure(c);
  failure ??= c.lastFailure;
  const terminal = terminalError(c, { outcome, error, fallbackErrorCode });
  const result = withIncidentId(c, finalError(c, outcome, terminal, failure), { outcome, error });
  const at = c.now();
  record(c, { kind: 'run_finished', traceId: c.traceId, at, ...attemptHistory(c, outcome, result?.code, at), outcome, error: result, totals: { ...c.totals } });
}

function createRecorderCtx(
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

export function createAiTraceRecorder(
  { sink, runId, agentId }: { sink: AiTraceSink; runId: string; agentId: string },
  options: AiTraceRecorderOptions = {},
): AiTraceRecorder {
  const c = createRecorderCtx({ sink, runId, agentId }, options);
  return {
    traceId: c.traceId,
    start: (args) => startRun(c, args),
    noteInput: (args) => noteRunInput(c, args),
    observe: (event) => observeEvent(c, event),
    finish: (outcome, extra) => finishRun({ c, ...outcome }, extra),
  };
}
