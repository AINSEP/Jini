import { reportedUsageMetadata } from '@jini-ai/core/contracts/ai-trace';
import { readRunTiming, RUN_TIMING_EVENT } from '../run-timing.js';
import { processExitNotice } from './process-exit.js';
import { failureReason, fromThrown, type FailureRecord } from '@jini-ai/core/redaction';
/** Framework-free daemon frame reduction, shared by live and saved chat turns.
 * Preserve named frame vocabulary, terminal classifications, error-before-success precedence,
 * compaction and paragraph boundaries so live and persisted turns agree. Notice strings, custom
 * event names and excluded run-ID prefixes are explicit host inputs, never product wire defaults.
 * Authenticated routing, ownership, boot repair and storage transactions remain host responsibilities. */

import { decodeSseFrames, parseSseRecord, type DecodedSseFrame } from "@jini-ai/core/primitives";
import { assistantContentFromEvents } from "../assistant-content.js";
import { recoverableSurfaceResource } from '../surface-recovery.js';
import { mergeAdjacentTextEvents } from "../compact-events.js";
import { dedupeToolUsesById } from "../tool-events.js";
import type { AgentEvent, ToolResultMediaBlock } from "@jini-ai/core/contracts/site/chat-core";
/**
 * @file The ONE translation from an agent-daemon run stream to chat events, shared by the browser
 * and the server.
 *
 * Purpose:
 * A daemon run streams `@jini-ai/protocol` frames (`agent`/`stdout`/`stderr`/`error`/`end`). A saved
 * chat row stores chat-core `AgentEvent`s plus a text `content` and a `run_status`. Until 2026-09-27
 * the frame-to-event translation lived only in the admin SPA (the host's `lib/assistant-transport.ts`),
 * so only a connected browser could turn a run into a saved answer: close the tab, or lose it to a
 * restart, and the row stayed `running` with no content forever (FINDING A,
 * `ADS-memory/reports/2026-09-27-stuck-chat-root-cause.md`).
 *
 * The server-side finalizer (`server/runtime/composition/modules/assistant-run-finalizer.ts`) now
 * saves the finished turn itself, and it must write exactly what the browser would have written. Two
 * copies of this switch would drift, so both import this file through the shared
 * `@jini-ai/chat/core/run-events` entry, with the host's bundler, test runner and TypeScript
 * resolving the same package contract.
 *
 * Architectural role:
 * PURE. No I/O, no DOM, no Node built-ins. The one value import is `@jini-ai/chat/core`'s content
 * rule, itself pure and React-free, so the saved `content` and the browser's can never differ.
 * `ReadableStream`/`TextDecoder` in {@link readSseFrames} are globals in both runtimes. Keep it that
 * way — the admin bundle imports it.
 */

import type { ChatRunStatus } from "../messages.js";
import type {
  RunAgentPayload, RunProtocolEventWire, TerminalOutcome, RunFrameOutcome, RunFrameCarry,
} from "@jini-ai/core/contracts/site/core-run-events";
export type {
  RunAgentPayload, RunProtocolEventWire, TerminalOutcome, RunFrameOutcome, RunFrameCarry,
} from "@jini-ai/core/contracts/site/core-run-events";

/** Compile-time pin: core's `RunFrameOutcome.terminal` is spelled as a literal union because core
 *  cannot import `ChatRunStatus` (derived from a runtime tuple). Either side drifting fails here. */
type TerminalChatRunStatus = Extract<ChatRunStatus, "succeeded" | "failed" | "canceled">;
type FrameTerminal = NonNullable<RunFrameOutcome["terminal"]>;
type AssertTrue<T extends true> = T;
type _TerminalStatusPin = AssertTrue<
  [FrameTerminal] extends [TerminalChatRunStatus] ? ([TerminalChatRunStatus] extends [FrameTerminal] ? true : false) : false
>;

/** Retain executor-decoded display correlation through both live and saved chat reduction.
 * Only the delegated bridge marks canonical rows; malformed optional metadata is ignored. O(1). */
function toolCallCorrelation({ payload }: { payload: RunAgentPayload }): Pick<Extract<AgentEvent, { kind: 'tool_use' }>, 'bridgeCall' | 'toolOrigin' | 'retryOf'> {
  const { bridgeCall: call, retryOf } = payload;
  return {
    // Wire metadata is optional. Only a nonempty string can name a predecessor.
    ...(typeof retryOf === 'string' && retryOf.length > 0 ? { retryOf } : {}),
    ...(payload.toolOrigin === 'bridge' ? { toolOrigin: 'bridge' as const } : {}),
    ...(isRecord(call) && typeof call.name === 'string' ? { bridgeCall: { name: call.name, input: call.input,
      ...(call.buffered === true ? { buffered: true } : {}) } } : {}),
  };
}

/** Display a wire scalar or JSON value using the existing empty-null convention. */
export function asString({ value }: { value: unknown }, _options: Record<string, never> = {}): string {
  if (typeof value === "string") return value;
  return value == null ? "" : JSON.stringify(value);
}
/**
 * Parses a `"usage"` wire payload into its renderable `AgentEvent`.
 *
 * The one case in {@link translateRunAgentPayload}'s switch with real branching: four independent
 * optional fields, each `typeof`-checked before use (a malformed/missing field must not throw or
 * silently coerce to `0`/`NaN`). Pulled out (2026-08-06, complexity pass, sixth pass) so those four
 * ternaries are scored in their own scope instead of the switch's — this is the fix for the earlier
 * `@complexityExemption`'s cognitive attribution on `translateRunAgentPayload`, which credited the
 * `mcp-ui`/`a2ui` cases (each a one-line unwrap, zero branching — see their own comments below) for
 * a cost that actually came from here.
 */


/** What the token counts cover, and how full the context was at the reply's last model call. */
function tokenCountScope({ payload }: { payload: RunAgentPayload }): Pick<Extract<AgentEvent, { kind: 'usage' }>, 'includesEarlierTurns' | 'inputSumsModelCalls' | 'lastCallInputTokens' | 'contextUsedTokens'> {
  const used = payload.contextUsedTokens;
  return {
    ...(typeof used === 'number' && Number.isSafeInteger(used) && used >= 0 ? { contextUsedTokens: used } : {}),
    ...(payload.includesEarlierTurns === true ? { includesEarlierTurns: true } : {}),
    ...(typeof payload.inputSumsModelCalls === "boolean" ? { inputSumsModelCalls: payload.inputSumsModelCalls } : {}),
    ...(typeof payload.lastCallInputTokens === "number" ? { lastCallInputTokens: payload.lastCallInputTokens } : {}),
  };
}

function reportedTokenTotal(total: unknown): { totalTokens?: number } {
  return typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 ? { totalTokens: total } : {};
}

/** Keep numeric usage and the model's stop reason; omit absent or malformed fields. */
export function parseUsageEvent({ payload }: { payload: RunAgentPayload }, _options: Record<string, never> = {}): AgentEvent {
  const usage = (payload.usage ?? {}) as Record<string, unknown>;
  return {
    kind: "usage",
    ...(typeof usage.input_tokens === "number" ? { inputTokens: usage.input_tokens } : {}),
    ...(typeof usage.output_tokens === "number" ? { outputTokens: usage.output_tokens } : {}),
    ...(typeof payload.costUsd === "number" ? { costUsd: payload.costUsd } : {}),
    ...(typeof payload.cumulativeCostUsd === "number" ? { cumulativeCostUsd: payload.cumulativeCostUsd } : {}),
    ...(typeof payload.costSessionId === "string" ? { costSessionId: payload.costSessionId } : {}),
    ...(typeof payload.durationMs === "number" ? { durationMs: payload.durationMs } : {}),
    ...(typeof payload.stopReason === "string" ? { stopReason: payload.stopReason } : {}),
    ...reportedUsageMetadata({ event: payload }), ...tokenCountScope({ payload }), ...reportedTokenTotal(usage.total_tokens),
  };
}
/**
 * Reduces one wire-level `RunAgentPayload` into zero or one renderable `AgentEvent`s.
 *
 * Exported (a pure function, so directly testable with no `EventSource`/`fetch` stub needed — see
 * `assistant-transport.transcript.test.ts`'s own module doc for the same reasoning applied to
 * `runPrompt`) so `assistant-transport.a2ui.test.ts` can assert the `"a2ui"` branch below in
 * isolation.
 *
 * @complexityExemption (2026-08-06, complexity pass, sixth pass; bar is ≤9/≤9) **Score: 12
 * cyclomatic / 3 cognitive. Bar: ≤9 cyclomatic AND ≤9 cognitive. Cyclomatic-only exemption —
 * cognitive already clears the bar since {@link parseUsageEvent} above took the switch's only real
 * branching out of this function's own scope.** (An earlier version of this comment attributed the
 * cognitive cost to the `mcp-ui`/`a2ui` cases below; that was wrong — an independent audit measured
 * that extracting `parseUsageEvent` alone drops cognitive from 11 to 3, which only makes sense if
 * `usage` was the real source. `mcp-ui`/`a2ui` are one-line unwraps with zero branching, exactly as
 * their own comments already said.) Cyclomatic stays over by construction, not by accident: this is
 * a flat `switch` over `RunProtocolEventWire`'s closed `payload.type` vocabulary, one `case` per
 * wire type, and cyclomatic counts every `case` as a branch regardless of shape. Tried and rejected:
 * a `Record<string, (payload) => AgentEvent | null>` lookup table scores lower but loses two things
 * a switch over a TS discriminated union keeps — exhaustiveness checking (a lookup table compiles
 * with a missing key; this switch does not, once `payload.type` is narrowed to the real union rather
 * than the wire's untyped `string`), and the ability to attach a multi-paragraph comment to one case
 * explaining a specific interop bug (the `mcp-ui`/`a2ui` cases' comments each document why THAT case
 * cannot fall through to `default` — see below). A lookup table would have to carry those as a
 * parallel structure, one step removed from the code they explain. Left as a `switch`, documented
 * here rather than only in this session's report.
 *
 * Superseded (2026-10-20, code-health wave 1; bar is ≤10/≤10): the flat switch is now TWO switches —
 * the chat-core event types here, and the UI-envelope / dropped / `ext` types in
 * {@link translateEnvelopePayload} below — so each scope stays under the cyclomatic bar while BOTH
 * keep what the paragraph above argued for: every case is still a `case` with its own comment
 * attached, not an entry in a parallel lookup table.
 */
/** Reduce one daemon payload; preserve UI envelopes and drop duplicate input fragments. */
export function translateRunAgentPayload({ payload }: { payload: RunAgentPayload }, _options: Record<string, never> = {}): AgentEvent | null {
  switch (payload.type) {
    case "status":
      return { kind: "status", label: asString({ value: payload.label }), ...(payload.detail ? { detail: asString({ value: payload.detail }) } : {}) };
    case "text_delta":
      return { kind: "text", text: asString({ value: payload.delta }) };
    case "thinking_delta":
      return { kind: "thinking", text: asString({ value: payload.delta }) };
    case "tool_use":
      return { kind: "tool_use", id: asString({ value: payload.id }), name: asString({ value: payload.name }), input: payload.input,
        ...toolCallCorrelation({ payload }) };
    case "tool_result":
      return toolResultEvent(payload);
    case "usage":
      return parseUsageEvent({ payload });
    case "raw":
      return { kind: "raw", line: asString({ value: payload.line }) };
    default:
      return translateEnvelopePayload(payload);
  }
}

function toolResultEvent(payload: RunAgentPayload): AgentEvent {
  return {
    kind: "tool_result",
    toolUseId: asString({ value: payload.toolUseId }),
    content: asString({ value: payload.content }),
    isError: Boolean(payload.isError),
    // Typed media (currently just images) the daemon attached alongside the flattened `content`
    // string — see `@jini-ai/protocol`'s `events.ts` doc on why the wire field is `unknown`
    // rather than a checked type here: the real shape is validated where `ToolCard` renders it.
    // Forwarded verbatim rather than re-validated a second time in this reducer — an
    // `Array.isArray` guard rather than a deep shape check, since a malformed entry inside it
    // is a rendering concern (`ToolCard`'s own `ToolResultMedia` already ignores anything that
    // isn't a recognized block), not a transport one.
    ...(Array.isArray(payload.media) ? { media: payload.media as readonly ToolResultMediaBlock[] } : {}),
    // Saved into events_json so a recovered run still blocks a repeat of this call.
    ...(payload.outcome === "unknown" ? { outcome: "unknown" as const } : {}),
  };
}

/** The payload types with no chat-core event of their own: UI envelopes, dropped types, and `ext`. */
function translateEnvelopePayload(payload: RunAgentPayload): AgentEvent | null {
  switch (payload.type) {
    // An MCP content block the daemon withheld from the tool result because it is for the HUMAN,
    // not the model (`@jini-ai/daemon`'s `delegated-tool-bridge.ts` → `tool-result-surfaces.ts`).
    // Explicit rather than left to `default` below because the shapes do not line up: the default
    // passes the WHOLE wire payload as `data`, but `@jini-ai/chat`'s `McpUiSurfaceCard` runs
    // `parseUIResource` over each event's `data` and that requires the bare `EmbeddedResource`
    // (`{type:'resource', resource:{uri,mimeType,text}}`). Handing it the envelope instead fails
    // the `type !== 'resource'` check and renders an empty frame — a silent no-op, which is the
    // worst possible failure for a confirmation dialog. Unwrapping here is what makes the two ends
    // meet. `name` must stay `"mcp-ui"` to match `MCP_UI_EXT_EVENT_NAME`.
    case "mcp-ui":
      if (isNoteSurface(payload.resource)) return { kind: "ext", name: "note-card", data: payload.resource };
      return { kind: "ext", name: "mcp-ui", data: recoverableSurfaceResource({ resource: payload.resource,
        exchange: 'surfaceExchange' in payload ? payload.surfaceExchange : undefined }) };
    // A2UI's own agent->renderer envelope (`@jini-ai/core`'s `SurfaceEmission` with
    // `channel: "a2ui"`, injected by `@jini-ai/daemon`'s `delegated-tool-bridge.ts` as
    // `{type: "a2ui", message: <AgentToRendererMessage>}`). Unwrapped to the bare `.message` here,
    // not left to the `default` branch below, for the same reason `mcp-ui` above is explicit:
    // `@jini-ai/chat/react`'s `A2uiSurfaceCard` (registered against `'a2ui'` in
    // `AssistantDock.tsx`) runs `extractSurfaceId`/`interpreter.applyAgentMessage` over each event's
    // `data` directly, and both require a bare, spec-shaped envelope — not the `{type, message}`
    // wire wrapper. Mirrors Jini's own reference host's identical `case "a2ui"` in
    // `examples/reference-web/src/daemon-transport.ts`.
    case "a2ui":
      return { kind: "ext", name: "a2ui", data: payload.message };
    // The wire has `thinking_start` alone. Drop it to preserve the existing reduction across transports.
    case "thinking_start":
      return null;
    // Streamed tool input (with `--include-partial-messages`): the finished `tool_use` carries the
    // same input whole, and nothing renders the fragments. Kept, they became one no-op `ext` event
    // per chunk in the saved row.
    case "tool_input_delta":
      return null;
    // thinking_start/stage_start/stage_end/surface_request/surface_response: no dedicated
    // chat-core variant. Routed through the `ext` escape hatch rather than dropped, so a future
    // renderer can opt in without a transport change.
    default:
      return { kind: "ext", name: payload.type, data: payload };
  }
}

/** Host-supplied status messages; no host branding or log path defaults. */
export interface RunNotices {
  readonly toolStepLimit: Extract<AgentEvent, { kind: "status" }>;
  readonly interrupted: Extract<AgentEvent, { kind: "status" }>;
  readonly neverStarted: Extract<AgentEvent, { kind: "status" }>;
  readonly canceledLabel: string;
  readonly failedLabel: string;
  readonly terminalDetail: (args: { outcome: TerminalOutcome }) => string;
}
/** The terminal `reason` of a run that hit its tool-step budget; also the `code` on its notice, so the pane can offer "Continue". */
export const MAX_TOOL_TURNS_REASON = "max_tool_turns";

/**
 * Turns a terminal stream `reason` into the one renderable event a human needs to see, or `null`
 * when the reason speaks for itself: the host notice for a run that used its tool-step budget, or a
 * fixed one for a reply that reached its output limit.
 *
 * Only those two qualify today, and they qualify for a specific reason: they are the terminal
 * reasons that are INDISTINGUISHABLE from success in the pane. `stop`/`end_turn` mean the
 * assistant finished; an `error` reason already renders as an error. A turn that hit the tool-step
 * ceiling just stops — mid-task, with whatever partial text it had, and nothing on screen saying
 * the work was cut short rather than completed. That is the failure this exists to close: the
 * server now reports the loop's real reason (`byok-provider-turn.ts`'s `normalizeTurnResult`
 * captures it instead of echoing the provider's last raw stop code), and until this, the browser
 * received that reason and dropped it.
 *
 * Rendered as a `status` event rather than an `error`, deliberately: nothing failed. The turn did
 * real work and stopped at a budget, and the useful next action is "ask it to continue", which is
 * what the detail says.
 */
export function terminalReasonNotice({ reason, notice }: { reason: string; notice: Extract<AgentEvent, { kind: "status" }> }, _options: Record<string, never> = {}): AgentEvent | null {
  if (reason === 'output_limit') return { kind: 'status', code: reason, label: 'The response reached its output limit.' };
  return reason === MAX_TOOL_TURNS_REASON ? { ...notice, code: MAX_TOOL_TURNS_REASON } : null;
}
/**
 * Reads that classification off a raw `end` frame, or `null` when the run succeeded, sent nothing,
 * or sent something unparseable.
 *
 * `code`/`signal`/`resumable` come back pre-rendered as display strings rather than as their wire
 * types, because both callers ({@link terminalOutcomeNotice} and {@link terminalFailureError}) want
 * the same human-facing rendering of an absent value (`"none"`/`"no"`) and neither does arithmetic
 * on them. Rendering once, here, is what stops the operator-facing notice and the persisted error
 * from describing the same dead run in two different ways.
 *
 * Every field is `typeof`-checked before use, and a malformed body returns `null` rather than
 * throwing: this runs inside an `EventSource` listener whose other job is to END the run, and a
 * throw there would strand the pane mid-turn over a cosmetic detail.
 */
/**
 * Whether a failed run never started a process: no exit code, no signal, not resumable. That is the
 * exact end the daemon's `failBeforeSpawn` and the host's own start refusals write, and a process
 * that did run always exits with a code or a signal.
 */


function neverStarted(outcome: TerminalOutcome): boolean {
  return outcome.status === "failed" && outcome.code === "none" && outcome.signal === "none" && outcome.resumable === "no";
}

/** Read non-successful daemon classification without throwing on malformed frames. */
export function readTerminalOutcome({ raw }: { raw: string | undefined }, _options: Record<string, never> = {}): TerminalOutcome | null {
  const payload = parseWirePayload(raw);
  if (!payload) return null;
  const status = payload.status;
  if (status !== "failed" && status !== "canceled") return null;
  return {
    status,
    code: typeof payload.code === "number" ? String(payload.code) : "none",
    signal: typeof payload.signal === "string" ? payload.signal : "none",
    resumable: payload.resumable === true ? "yes" : "no",
  };
}
/**
 * Turns a daemon `end` frame's terminal outcome into a visible `status` event when — and only when —
 * the run did NOT succeed.
 *
 * WHY THIS EXISTS (2026-09-06 chat-death investigation, `ADS-memory/reports/2026-09-06-chat-death-investigation.md`):
 * `@jini-ai/protocol`'s `RunEndPayload` carries `status`/`code`/`signal`/`resumable`, and
 * `@jini-ai/daemon`'s `finish()` is the ONLY event a terminal run emits — there is no separate
 * `error` frame for a failed run. {@link subscribeToRun}'s `end` listener read only `reason` (a
 * field `RunEndPayload` does not even have — it is BYOK-only), so a run the daemon had already
 * classified `failed` arrived here indistinguishable from a completed one, was reported through
 * `onDone`, and was persisted to `chat.db` as `run_status='succeeded'` with empty content. Two such
 * rows existed in the investigated host's `chat.db` — one `codex`, one `claude`, 578 ms and 552 ms — and they
 * are what "the chat just craps out with no error" actually looks like on disk.
 *
 * This is the SEEN half of that fix; {@link terminalFailureError} below is the WRITTEN-DOWN half
 * (2026-09-07, owner-approved). An earlier version of this comment said the persistence change was
 * deliberately NOT made and was out of scope until the owner signed off — that is no longer true,
 * and the two halves stayed separate functions only because they disagree on exactly one input:
 * `canceled` earns a notice but is not a failure.
 *
 * Returns `null` for a successful or absent status so a normal turn gains no extra event.
 */
// "exited without answering" would be false here: no process ever ran.


function frameFailure(payload: Record<string, unknown> | null | undefined): FailureRecord | undefined {
  if (isRecord(payload?.failure) && typeof payload.failure.code === 'string') return fromThrown({ error: payload.failure });
  if (payload?.status !== 'failed' || typeof payload.reason !== 'string') return;
  const reason = payload.reason.trim();
  // Provider reason tokens carry no diagnostic text. The budget token also has its own notice.
  if (!reason || reason === 'error' || reason === 'max_tool_turns') return;
  return fromThrown({ error: reason }, { code: 'AGENT_EXECUTION_FAILED' });
}

function failureNotice(failure: FailureRecord): AgentEvent {
  return { kind: 'status', code: failure.code, label: failureReason({ failure }), failure };
}

function frameError(failure: FailureRecord, message = failureReason({ failure })): Error {
  return Object.assign(new Error(message), { failure, code: failure.code });
}

const SAVED_WORK_REPLY_FAILURE = 'Changes were saved, but the reply could not finish.';
const SAVED_WORK_TERMINAL_CODE = 'run_terminal_work_saved';

function terminalFailureNotice(raw: string | undefined): AgentEvent | null {
  const payload = parseWirePayload(raw);
  const failure = frameFailure(payload);
  // A recorded durable commit is independent of the terminal error in the reply.
  if (payload?.workSaved === true) {
    return { kind: 'status', code: SAVED_WORK_TERMINAL_CODE, label: SAVED_WORK_REPLY_FAILURE,
      ...(failure === undefined ? {} : { failure }),
    };
  }
  return failure ? failureNotice(failure) : null;
}

/** A visible terminal classification rendered with host-supplied copy. */
export function terminalOutcomeNotice({ raw, notices }: { raw: string | undefined; notices: RunNotices }, _options: Record<string, never> = {}): AgentEvent | null {
  const outcome = readTerminalOutcome({ raw });
  if (!outcome) return null;
  const notice = outcome.status === 'failed' ? terminalFailureNotice(raw) : null;
  if (notice) return notice;
  if (neverStarted(outcome)) return { ...notices.neverStarted };
  return { kind: "status", label: outcome.status === "canceled" ? notices.canceledLabel : notices.failedLabel,
    detail: notices.terminalDetail({ outcome }) };
}
/**
 * The reportable `Error` for a daemon `end` frame the daemon itself classified as `failed`, or
 * `null` for every other terminal outcome.
 *
 * WHY THIS EXISTS (2026-09-07, owner-approved): it is what makes a dead run RECOVERABLE FROM THE
 * DATABASE ALONE. Until now a failed run was reported only through `onDone`, so the durable record
 * said `run_status='succeeded'` with empty content: the live transcript was the ONLY place the
 * failure was visible, and once it was gone the row was indistinguishable from a successful turn
 * that happened to answer with nothing. That lie is why diagnosing chat deaths burned multiple
 * sessions and carried a wrong premise through two handoffs. `f682eff2` deliberately left it in
 * place ("a behavior change to what the product writes down... out of scope until the owner signs
 * off"); the owner has now signed off, and this is that change.
 *
 * NOTHING IN THIS FILE COMPUTES `runStatus`. Three pieces of `@jini-ai/chat` do, and the whole
 * effect of this function rests on all three:
 *   1. `useRunStream`'s `onError` sets the run's status to `'error'` — and its `onDone` is written
 *      as `prev.status === 'error' ? prev.status : 'done'`, so an `onDone` arriving AFTER this
 *      preserves the failure instead of overwriting it. That is what lets {@link subscribeToRun}
 *      report the failure and STILL settle the run through `finish()` with its collected events
 *      intact, rather than having to choose between the two. The call order in that listener is
 *      load-bearing, not incidental.
 *   2. `useConversation` maps run status `'error'` to `ChatMessage.runStatus: 'failed'`.
 *   3. `isTerminalRunStatus` already counts `'failed'` as terminal, so `assistant-chats.ts`'s
 *      `persistableMessages` KEEPS the message (it discards only still-streaming turns) and
 *      `AssistantDock/hooks/AssistantDock.hooks.tsx`'s `shouldPublishOnMessagesChange` still
 *      settles the dock. A failed run therefore cannot hang the pane waiting for a terminal state
 *      that never arrives — which is the failure this change would otherwise have traded the wrong
 *      record for.
 *
 * `canceled` is excluded on purpose: a run the operator stopped is not a failure, and
 * `useRunStream.cancel()` already stamps its own `'canceled'` status. Marking it `failed` would
 * swap one wrong record for another.
 *
 * Historical rows are NOT retrofitted. The investigated host's `chat.db` held 2 such rows on 2026-09-07 and
 * the pre-split `content.db` copy held 6; nothing distinguishes a genuinely empty
 * successful answer from a death after the fact, so a migration could only guess. Going-forward
 * correctness is the goal.
 */


/** Report a failed run; operator cancellation is not a failure. */
export function terminalFailureError({ raw }: { raw: string | undefined }, _options: Record<string, never> = {}): Error | null {
  const outcome = readTerminalOutcome({ raw });
  if (!outcome || outcome.status !== "failed") return null;
  const payload = parseWirePayload(raw);
  const failure = frameFailure(payload);
  // Keep the original error reference and diagnostics while presenting the confirmed save.
  if (payload?.workSaved === true) {
    return frameError(failure ?? { code: 'CHAT_AGENT_PROCESS_EXITED' }, SAVED_WORK_REPLY_FAILURE);
  }
  if (failure) return frameError(failure);
  return terminalProcessFailure(outcome);
}

function terminalProcessFailure(outcome: NonNullable<ReturnType<typeof readTerminalOutcome>>): Error {
  // A launch refusal has no process exit to diagnose.
  if (neverStarted(outcome)) return Object.assign(new Error("The run failed before the agent started."), { code: "CHAT_AGENT_NOT_STARTED" });
  const evidence = fromThrown({ error: {
    code: 'CHAT_AGENT_PROCESS_EXITED',
    exitCode: outcome.code === 'none' ? undefined : Number(outcome.code),
    signal: outcome.signal === 'none' ? undefined : outcome.signal,
  } });
  return Object.assign(new Error(processExitNotice(outcome.resumable === 'yes' ? 'yes' : 'no')), { code: evidence.code, failure: evidence });
}
/** Reads a terminal frame's `reason` from either stream shape without letting a malformed or absent
 *  body prevent the turn from ending: the daemon path wraps it in a `RunProtocolEventWire.payload`,
 *  the BYOK path sends a bare `{reason}`, and `subscribeToRun`'s `end` event may carry no data at
 *  all. A notice is a nicety; finishing the run is not. */


/** Read a wrapped daemon or bare provider terminal reason, failing soft. */
export function readTerminalReason({ raw, wrapped }: { raw: string | undefined; wrapped: boolean }, _options: Record<string, never> = {}): string {
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const source = wrapped ? ((parsed.payload ?? {}) as Record<string, unknown>) : parsed;
    return asString({ value: source.reason });
  } catch {
    return "";
  }
}

/** Preserve chat's per-line trimming and default event name; omit data-less keepalives. */
function chatFrame(frame: DecodedSseFrame): { event: string; data: string } | null {
  return frame.dataLines.length > 0
    ? { event: frame.event?.trim() ?? "message", data: frame.dataLines.map(line => line.trim()).join("\n") }
    : null;
}
/**
 * Parses one blank-line-delimited SSE frame's raw text into `{event, data}`, split out as its own
 * pure function so it is directly testable with a plain string, no `ReadableStream`/reader involved.
 *
 * Returns `null` for a frame with no `data:` lines — {@link readSseFrames} skips yielding those
 * (a bare `event: ping` keepalive, for example, or a frame carrying only an `id:` field).
 */


/** Parse the existing named SSE framing; bare keepalive frames return null. */
export function parseFrame({ rawFrame }: { rawFrame: string }, _options: Record<string, never> = {}): { event: string; data: string } | null {
  return chatFrame(parseSseRecord({ rawFrame }));
}
/**
 * Splits a `text/event-stream` response body into `{event, data}` frames. Frames are
 * blank-line-delimited per the SSE spec; per-frame field parsing lives in {@link parseFrame} above.
 *
 * @complexity O(n) in response body bytes; O(1) additional buffering per chunk beyond the
 * not-yet-terminated tail of the current frame.
 * @overallScore 100
 */


/** Decode complete named frames; cancellation always releases its reader. Inherits shared framing costs. */
export async function* readSseFrames(
  source: { body: ReadableStream<Uint8Array> } | { reader: ReadableStreamDefaultReader<Uint8Array> },
  { includeCursor = false }: { includeCursor?: boolean } = {},
): AsyncGenerator<{ event: string; data: string; cursor?: string | undefined }> {
  const reader = 'body' in source ? source.body.getReader() : source.reader;
  let cursor: string | undefined;
  let ended = false;
  async function* chunks(): AsyncGenerator<Uint8Array> {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) { ended = true; return; }
      yield value;
    }
  }
  try {
    for await (const decoded of decodeSseFrames({ source: chunks() }, { flushFinalFrame: false })) {
      const frame = chatFrame(decoded);
      cursor = decoded.id ?? cursor;
      if (frame) yield includeCursor ? { ...frame, cursor } : frame;
    }
  } finally {
    // Upstream cleanup can remain pending after the last frame. Release the lock immediately.
    if (!ended) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
/**
 * Whether the agent daemon holds this run, so its event stream can be read at
 * `/api/runs/:id/events`. A BYOK or AG-UI run id names a turn that lived on one browser request, and
 * there is nothing server-side to watch.
 */


/** Identify runs held by the daemon using the host's excluded ID prefixes. */
export function isDaemonRunId({ runId, excludedPrefixes }: { runId: string; excludedPrefixes: readonly string[] }, _options: Record<string, never> = {}): boolean {
  return runId.length > 0 && !excludedPrefixes.some(prefix => runId.startsWith(prefix));
}

/** Copy the host's interruption notice into a saved turn. */
export function runInterruptedNotice({ notice }: { notice: Extract<AgentEvent, { kind: "status" }> }, _options: Record<string, never> = {}): AgentEvent {
  return { ...notice };
}
/**
 * A chat message's `content` for a list of events: `@jini-ai/chat`'s own rule
 * (`assistantContentFromEvents`, also what `useConversation` uses for a live turn), so a row the
 * server finalizes reads the same as one the browser saved. That rule puts a paragraph break where a
 * tool call or card sat between two text runs, so a working note is never glued onto the answer.
 */


/** Use the same paragraph-boundary rule as a live chat turn. */
export function runContentFromEvents({ events }: { events: readonly AgentEvent[] }, _options: Record<string, never> = {}): string {
  return assistantContentFromEvents({ events });
}
/**
 * The events to SAVE for a turn: streamed `text`/`thinking` deltas joined into one event per run
 * (`@jini-ai/chat`'s `mergeAdjacentTextEvents`). Live, one event per few tokens is what streams words
 * onto the screen; saved, it only repeats the event wrapper per token. Used by every saver (the server
 * finalizer and the chat PUT route the browser saves through), so both write the same shape.
 */


/** Compact adjacent text/thinking deltas and keep the first occurrence of each tool-call ID.
 * Replayed tool calls must not become duplicate history rows. Other events retain their order.
 * @complexity O(n + total text length) time and O(n) space for n events.
 */
export function runEventsForSave({ events }: { events: readonly AgentEvent[] }, _options: Record<string, never> = {}): AgentEvent[] {
  return mergeAdjacentTextEvents({ events: dedupeToolUsesById({ events: [...events] }) });
}

function parseWire(raw: string | undefined): RunProtocolEventWire | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed as unknown as RunProtocolEventWire : null;
  } catch {
    return null;
  }
}

/** A wire frame's `payload` when it is a plain object; `null` for an absent, malformed or bare body. */
function parseWirePayload(raw: string | undefined): Record<string, unknown> | null {
  const payload: unknown = parseWire(raw)?.payload;
  return isRecord(payload) ? payload : null;
}

function parseJsonLine(line: string): Record<string, unknown> | null {
  if (!line.startsWith("{")) return null;
  try {
    // A line starting with `{` either parses to a plain object or throws; it cannot parse to an
    // array, a scalar or `null`, so no shape check is needed after the parse.
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
/** `{attempt, maxAttempts}` from an `api_retry` line, keeping only the fields it actually carries. */
// `api_retry` is Claude Code's own line shape, so the service it names is Claude.


function retryData(line: Record<string, unknown>): Record<string, string | number> {
  const attempt = numberOf(line.attempt);
  const maxAttempts = numberOf(line.max_retries);
  return { ...(attempt !== undefined ? { attempt } : {}), ...(maxAttempts !== undefined ? { maxAttempts } : {}), service: "Claude" };
}
/**
 * Claude Code's stdout heartbeats → typed `status` events for the live activity line
 * (`@jini-ai/chat`'s `run-activity.ts` reads `code`/`data`). `null` for any other line.
 */


function heartbeatStatus(line: Record<string, unknown>): AgentEvent | null {
  if (line.type === "tool_progress") {
    const elapsedSeconds = numberOf(line.elapsed_time_seconds);
    return { kind: "status", code: "tool_progress", label: "tool_progress", ...(elapsedSeconds !== undefined ? { data: { elapsedSeconds } } : {}) };
  }
  if (line.type !== "system") return null;
  if (line.subtype === "api_retry") {
    const detail = [numberOf(line.error_status), typeof line.error === "string" ? line.error : undefined].filter((p) => p !== undefined).join(" ");
    return { kind: "status", code: "api_retry", label: "api_retry", ...(detail ? { detail } : {}), data: retryData(line) };
  }
  if (line.subtype === "thinking_tokens") return { kind: "status", code: "thinking", label: "thinking" };
  return null;
}
/**
 * Lines the daemon has already parsed into typed events, so keeping them as `raw` only stores them
 * twice: `stream_event` (the token-by-token echo `--include-partial-messages` adds → `text`), and the
 * whole `assistant`/`user` messages (→ `text`/`thinking`/`tool_use`/`tool_result`). The `user` echo
 * repeats every tool result: one "summarize my posts" turn saved 129 KB of them. Matched on the
 * line's start, not a parse, because a long line arrives split over several stdout chunks and its
 * first piece is not valid JSON on its own. Claude Code writes `type` first on every line.
 */


const ECHO_LINE = /^\{"type":"(?:stream_event|assistant|user)"/;
/**
 * One CLI stdout/stderr chunk → events. Every JSON line that is a heartbeat also yields a typed
 * `status` event; echo lines ({@link ECHO_LINE}) are dropped — with a `carry`, including the later
 * chunks of a split one; everything else stays in ONE `raw` event, verbatim. A chunk with no JSON
 * lines at all (a plain-format CLI) is one `raw` event, as before.
 */


function chunkEvent(raw: string | undefined, channel: string, carry?: RunFrameCarry): AgentEvent[] {
  const frame = parseWire(raw);
  if (!frame) return [];
  const chunk = asString({ value: (frame.payload as { chunk?: unknown } | null)?.chunk });
  if (carry) carry.openEchoChannels ??= new Set();
  const open = carry?.openEchoChannels;
  const { kept: line, statuses } = splitChunk({ chunk, channel }, { open });
  return line.length > 0 ? [{ kind: "raw", line }, ...statuses] : statuses;
}

/** A chunk's non-echo text and heartbeat statuses. Kept pieces rejoin verbatim when none are echoes. */
function splitChunk(
  { chunk, channel }: { chunk: string; channel: string },
  { open }: { open?: Set<string> | undefined } = {},
): { kept: string; statuses: AgentEvent[] } {
  const statuses: AgentEvent[] = [];
  let kept = "";
  chunk.split(/(?<=\n)/).forEach((piece, index) => {
    if (isEchoPiece({ piece, channel, first: index === 0 }, { open })) return;
    const status = pieceStatus(piece);
    if (status) statuses.push(status);
    kept += piece;
  });
  return { kept, statuses };
}

/** Whether a piece belongs to an echo line, updating which channels are mid-way through one. */
function isEchoPiece(
  { piece, channel, first }: { piece: string; channel: string; first: boolean },
  { open }: { open?: Set<string> | undefined } = {},
): boolean {
  // Only a chunk's first piece can continue the previous chunk's line; splitting on "\n" starts
  // every later piece on a fresh line. Channels are tracked apart: stderr can interleave mid-line.
  const echo = (first && open?.has(channel) === true) || ECHO_LINE.test(piece.trimStart());
  if (echo && !piece.endsWith("\n")) open?.add(channel);
  else open?.delete(channel);
  return echo;
}

function pieceStatus(piece: string): AgentEvent | null {
  const line = parseJsonLine(piece.trim());
  return line ? heartbeatStatus(line) : null;
}
// Order matters and matches the browser's `end` listener: the `max_tool_turns` notice first, then
// the failed/canceled notice, then the failure itself.


function endOutcome(raw: string | undefined, notices: RunNotices): RunFrameOutcome {
  const events: AgentEvent[] = [];
  const reasonNotice = terminalReasonNotice({ reason: readTerminalReason({ raw, wrapped: true }), notice: notices.toolStepLimit });
  if (reasonNotice) events.push(reasonNotice);
  const outcomeNotice = terminalOutcomeNotice({ raw, notices });
  if (outcomeNotice) events.push(outcomeNotice);
  const error = terminalFailureError({ raw });
  const outcome = readTerminalOutcome({ raw });
  const terminal = outcome?.status ?? "succeeded";
  const timing = readRunTiming(parseWirePayload(raw)?.timing);
  if (timing) events.push({ kind: "ext", name: RUN_TIMING_EVENT, data: timing });
  return error ? { events, error, terminal } : { events, terminal };
}
/**
 * Translates one named daemon SSE frame (`event:` name plus raw `data:` text) into its effect on the
 * turn. The browser's `subscribeToRun` dispatches the result to `RunHandlers`; the server finalizer
 * folds it into the row it saves. Never throws: a malformed frame yields no events rather than
 * stranding either reader mid-turn.
 *
 * An `error` frame with no data is a connection error, not a run error — the browser's
 * `EventSource` reports those on the same event name, so it must check for data before calling this.
 *
 * @complexity O(size of the frame).
 */
/** Fold one named daemon frame into events, a failure and an optional terminal status. */
export function translateRunFrame({ kind, raw, notices }: { kind: string; raw: string | undefined; notices: RunNotices }, { carry, onAgentPayload }: { carry?: RunFrameCarry; onAgentPayload?: (payload: Record<string, unknown>) => void } = {}): RunFrameOutcome {
  switch (kind) {
    case "agent":
      return { events: agentFrameEvents(raw, onAgentPayload) };
    // The agent CLI's own output. `stderr` is where a dying CLI says WHY it is dying.
    case "stdout":
    case "stderr":
      return { events: chunkEvent(raw, kind, carry) };
    case "error":
      return errorFrameOutcome(raw);
    case "end":
      return endOutcome(raw, notices);
    default:
      return { events: [] };
  }
}

function agentFrameEvents(raw: string | undefined, onAgentPayload?: (payload: Record<string, unknown>) => void): AgentEvent[] {
  const payload = parseWirePayload(raw);
  const translated = typeof payload?.type === "string" ? translateRunAgentPayload({ payload: payload as RunAgentPayload }) : null;
  if (!translated || !payload) return [];
  onAgentPayload?.(payload);
  return [translated];
}

// Shown AND saved as a status line, not only reported: the error is live-only state, so without
// the event the saved turn (and a reload) showed a bare "failed" with the reason lost. This is
// where the daemon's plain pre-spawn reason ("The assistant could not start: ...") and the
// host's start refusals reach the user.
function errorFrameOutcome(raw: string | undefined): RunFrameOutcome {
  const payload = parseWirePayload(raw);
  const failure = frameFailure(payload);
  if (failure) return { events: [failureNotice(failure)], error: frameError(failure) };
  const error = isRecord(payload?.error) ? payload.error : undefined;
  const rawMessage = payload?.message ?? error?.message;
  const message = fromThrown({ error: rawMessage }).vendorMessage ?? "agent run failed";
  return { events: [{ kind: "status", label: message, ...(typeof error?.code === "string" ? { code: error.code } : {}) }], error: new Error(message) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNoteSurface(value: unknown): boolean {
  const resource = isRecord(value) ? value.resource : undefined;
  const meta = isRecord(resource) ? resource._meta : undefined;
  return isRecord(meta) && isRecord(meta.note) && meta.note.kind === 'note';
}
