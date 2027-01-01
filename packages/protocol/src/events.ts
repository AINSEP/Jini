import type { RunErrorPayload } from './errors.js';

export const RUN_PROTOCOL_VERSION = 1;

/** The boundary that refused tool input, independent of its error wording. */
export type ToolInputFailureStage = 'invalid_envelope' | 'invalid_command_arguments';

/**
 * Transport-neutral run-event envelope. HTTP/SSE, CLI JSON-lines, MCP
 * notifications, and the sidecar wire format are each a projection of this
 * shape — none of them owns it (extraction-plan §12 C2: one canonical event
 * envelope, not an SSE-shaped one).
 *
 * **Fixed 2026-07-19** (swarm-consensus architecture debate, Claude Fable 5 finding F-B —
 * see `ADS-memory/reports/swarm-consensus/runs/2026-07-19T1632-consensus-report.md`): the
 * shipped shape used to be exactly `{ id, event, data }` — SSE's own three wire fields, the
 * literal anti-pattern this module's doc comment already warned against while not actually
 * avoiding it. The fields below are C2's full envelope.
 */
export interface RunEvent<Name extends string, Payload> {
  /** The run this event belongs to. Lets one multiplexed connection carrying many runs' events attribute each event without external bookkeeping (impossible with the pre-fix shape). */
  runId: string;
  /**
   * Globally unique id for this specific event delivery, for client-side at-least-once-
   * delivery dedup (extraction-plan §12 C2: "delivery is at-least-once and the client
   * reducer deduplicates"). Distinct from `opaqueCursor`: this identifies the event, that
   * identifies a position to resume *from*. Today derived deterministically as
   * `` `${runId}:${opaqueCursor}` ``, never caller-supplied.
   */
  eventId: string;
  /** Monotonic per-run cursor for replay/reconnect (a transport's Last-Event-ID is one projection of this). Always assigned by the durable EventLog kernel port — never by a caller or a transport. */
  opaqueCursor: string;
  readonly protocolVersion: typeof RUN_PROTOCOL_VERSION;
  /** Epoch-ms wall-clock time the event was recorded (`EventLogEntry.recordedAt`). Silently dropped by the pre-fix envelope. */
  ts: number;
  kind: Name;
  payload: Payload;
  /**
   * `'durable'` for every event today: `opaqueCursor` only ever references committed,
   * replayable entries — there is no ephemeral/non-replayable delivery channel implemented
   * yet. `RunAgentPayload`'s `tool_input_delta`/`thinking_delta` streaming-preview variants
   * are the likely first candidates for a future `'ephemeral'` channel (extraction-plan §12
   * C2: "ephemeral previews... are a separate explicitly-non-replayable channel"), but
   * building that channel is separate, larger work. This field exists now so a future
   * ephemeral producer doesn't have to widen the envelope type again.
   */
  durability: 'durable' | 'ephemeral';
}

export interface RunStartPayload {
  runId: string;
  /** Opaque caller-owned grouping reference. Persisted so a lifecycle can rebuild its run index after a host restart. */
  contextRef: string;
  agentId?: string;
  /** Caller-supplied idempotency key; a duplicate start with the same key must replay the existing run rather than starting a second one. */
  idempotencyKey?: string;
}

export interface RunChunkPayload {
  chunk: string;
}

export interface RunEndPayload {
  /** Bounded timings captured by the lifecycle for this attempt, when enabled. */
  timing?: {
    readonly startedAt: number;
    readonly firstTokenAt?: number;
    readonly approvalWaitMs?: number;
    readonly tools: readonly { readonly name: string; readonly durationMs: number }[];
    readonly toolsTruncated?: true;
  };
  failure?: NonNullable<RunErrorPayload['failure']>;
  code: number | null;
  signal?: string | null;
  status?: 'succeeded' | 'failed' | 'canceled';
  /** The reply failed after a tool explicitly reported a durable commit. */
  workSaved?: true;
  /** True when a `failed` run can be recovered by resuming the underlying agent-CLI session instead of starting a new run. */
  resumable?: boolean;
  /**
   * Why the turn ended when that is more specific than the exit status, using the same vocabulary
   * as the direct-provider loops' terminal `end` event. `max_tool_turns` means the run stopped at
   * its tool/turn budget rather than finishing: a host should offer to continue the conversation
   * instead of presenting the partial answer as complete. Absent for an ordinary ending.
   */
  reason?: string;
  /**
   * The child agent CLI's own session/thread identifier, when its stream reported one (e.g.
   * OpenCode's `sessionID`, Codex's `thread_id`, Qoder's/Claude's `session_id`) — gap 5 of the
   * run/chat orchestration swarm-consensus Final Recommendation. A host reads this after a run
   * ends to link its *own* next `start()` call (new `runId`, same `contextRef`) back to the
   * underlying CLI session, e.g. passing a resume flag to the next spawn. This is metadata for a
   * host's own follow-up run, not something `RunLifecycle.resume()` itself uses — `resume()`
   * remains a pure attempt-recovery state-machine flip on the same run, unaffected by this field.
   */
  sessionRef?: string;
}

/** The image-event origin accepted by the current wire protocol. */
export const GENERATED_IMAGE_ORIGIN = 'codex';

export type RunAgentPayload =
  | { type: 'generated_image'; id: string; origin: typeof GENERATED_IMAGE_ORIGIN; status: 'completed'; contentId: string }
  /** Host-assembled installed guidance, displayed only after successful delivery. */
  | { type: 'agent_plugins'; conversationId: string; state: { decision: { selected: readonly string[]; asked?: boolean } | null; excluded: readonly string[] }; plugins: readonly { id: string; name: string }[] }
  | {
      type: 'status'; label: string; model?: string; ttftMs?: number; detail?: string;
      /** Concrete prior model on a structured `model_switch` receipt. */
      previousModel?: string;
      /** Agent CLI session/thread locator, reported early so hosts can checkpoint before terminal end. */
      sessionId?: string;
    }
  /**
   * The chat's "Always on" process, as of this run. `awake`: the agent stays up after the run and
   * answers peers; `asleep`: no process, peer mail waits for the next owner turn; `busy`: the shared
   * pool is full, so this run ends its process; `unavailable`: the runtime can not stay up (`reason` says why).
   * `peerTurns` says how peers are handled: `gated` (answered with tools off) or `record-only`.
   * `model` and `effort` are what the process answering this run launched with, on `awake` only.
   * `notApplied` names each requested setting the launch could not carry, with its own code.
   */
  | { type: 'live_chat_status'; state: 'awake' | 'asleep' | 'busy' | 'unavailable'; peerTurns: 'gated' | 'record-only'; address?: string; reason?: string; model?: string; effort?: string;
      notApplied?: { setting: 'model' | 'effort'; code: 'LIVE_CHAT_MODEL_NOT_APPLIED' | 'LIVE_CHAT_EFFORT_NOT_APPLIED'; reason: string }[] }
  | { type: 'text_delta'; delta: string }
  | { type: 'thinking_start' }
  | { type: 'thinking_delta'; delta: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown;
      /** ID of the earlier tool call this explicitly replaces, for transcript display. */
      retryOf?: string;
      /** Display correlation only; never authorizes a call. CLI dialects are decoded by the executor. */
      bridgeCall?: { name: string; input: unknown; buffered?: boolean };
      /** Server-verified identity of the bridge execution echoed by this CLI wrapper. */
      delegatedToolUseId?: string;
      /** Only the daemon's delegated bridge stamps a canonical execution. */
      toolOrigin?: 'bridge' }
  | { type: 'tool_input_delta'; id: string; name: string; delta: string }
  /**
   * `media`: typed content blocks a tool result carries ALONGSIDE `content`, for a UI to render
   * directly — an image, today; more block types later without another wire change. Additive and
   * optional: a tool that returns none, which is every tool this codebase ships as of this field's
   * introduction, produces an identical wire event to before.
   *
   * Typed `unknown` here for the same reason `mcp-ui`'s `resource` and `a2ui`'s `message` are
   * (see their own docs below): `@jini-ai/protocol` sits below every feature package and must not
   * depend sideways on one for a single variant's shape. The real vocabulary
   * (`{type:'text',text}` / `{type:'image',mimeType,data}`, MCP's own content-block convention —
   * these blocks come FROM MCP tool results, so reusing its vocabulary beats inventing a fourth
   * one) is `@jini-ai/daemon`'s `tool-result-media.ts`, and `@jini-ai/chat`'s `AgentEvent` ports
   * (does not import — see `tools.ts`'s own module doc on why chat-core stays free of a
   * `@jini-ai/protocol` dependency) the same shape for `ToolCard` to render.
   *
   * Deliberately NOT routed through the `mcp-ui` withheld-surface mechanism above: that path exists
   * for a security property (a UI-only resource must never reach the model — see `mcp-ui`'s doc),
   * and forcing an image through it would mean building the general MCP-UI host (iframe rendering,
   * `registerMcpUiSurfaceRenderer`) this field is deliberately scoped to avoid needing yet. `media`
   * blocks stay on the ordinary `tool_result` event, visible to whatever reads the run stream — the
   * model still only ever sees `content`, since no driver forwards `media` into a prompt.
   */
  | {
      type: 'tool_result'; toolUseId: string; content: string; isError?: boolean; media?: unknown;
      /** Trusted acknowledgment of a durable write by the canonical tool bridge. */
      workSaved?: true;
      /** A validated wrapper or command-input refusal. Omitted for unrelated failures. */
      failureStage?: ToolInputFailureStage;
      /** What a failed call's source says went wrong: a thrown error or a structured error field.
       * Never the call's output. A trace saves no error text for a failed call without it. */
      errorMessage?: string;
      /** The call may or may not have run; `@jini-ai/chat` keeps a repeat blocked until verified. */
      outcome?: 'unknown';
      /** Child threads explicitly associated with this native tool result. */
      childThreads?: readonly {
        readonly threadId: string;
        readonly status?: string;
        readonly nativeEventType?: string;
        readonly nativeEventText?: string;
      }[];
      /** Optional v1 echo hint; only a daemon-verified match may replace content with a note. */
      delegatedToolUseId?: string;
    }
  | {
      type: 'usage';
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
        reasoning_tokens?: number;
        total_tokens?: number;
      };
      stopReason?: string;
      usageId?: string;
      sessionCost?: { amount: number; currency: string };
      costUsd?: number; cumulativeCostUsd?: number; costSessionId?: string; durationMs?: number;
      /**
       * The token counts can also cover earlier replies of a resumed CLI session, by an unknown
       * amount. Don't add them to other replies' counts. Absent: they cover this reply only.
       */
      includesEarlierTurns?: boolean;
      /**
       * `usage.input_tokens` adds up several model calls, so it is not the context size.
       * False: it counts one call. Absent: the runtime does not say.
       */
      inputSumsModelCalls?: boolean;
      /**
       * Input tokens of the reply's last model call: how full the context is. `usage.input_tokens`
       * can be a sum over several calls. Absent when the runtime does not report it.
       */
      lastCallInputTokens?: number;
      /** Reported context occupancy in tokens, separate from billable usage. */
      contextUsedTokens?: number;
    }
  | { type: 'raw'; line: string }
  /**
   * Announces a named sub-stage of a multi-step agent run beginning/ending — generic scaffolding
   * for any driver that structures its work into stages (a build pipeline, a multi-pass review,
   * a plan/execute/verify loop), not tied to any one product's own pipeline concept. Added for
   * `@jini-ai/agui`'s generalization of OD's `pipeline_stage_started`/`pipeline_stage_completed`
   * events — see `070311a07^:packages/agentic/source-map.md` for the full reasoning and two-consumer
   * justification. Flows through the existing `RunLifecycle.emit('agent', ...)` channel exactly
   * like `tool_use`/`tool_result` already do; no driver in this codebase produces these yet.
   */
  | { type: 'stage_start'; stageId: string; label?: string; iteration?: number }
  | { type: 'stage_end'; stageId: string; iteration?: number }
  /**
   * A human-in-the-loop request/response pair: the agent asks a structured question (with an
   * opaque, caller-defined `payload`) and gets an arbitrary `value` back. Generic scaffolding for
   * "the agent needs the user to answer something mid-run" — not a UI component/data-binding
   * protocol (see the real, much larger A2UI spec at a2ui.org for that different, out-of-scope
   * problem). Added for `@jini-ai/agui`'s generalization of OD's `genui_surface_request`/
   * `genui_surface_response`/`genui_surface_timeout` events — see `070311a07^:packages/agentic/source-map.md`.
   * A timeout is represented as a `surface_response` with `respondedBy: 'auto'`, mirroring OD's
   * own collapsing of its two response-shaped event kinds into one. No driver in this codebase
   * produces these yet.
   */
  | { type: 'surface_request'; surfaceId: string; surfaceKind: 'form' | 'choice' | 'confirmation' | 'oauth-prompt'; payload: unknown }
  | { type: 'surface_response'; surfaceId: string; value: unknown; respondedBy: 'user' | 'agent' | 'auto' | 'cache' }
  /**
   * Carries one real A2UI (a2ui.org v1.0) agent→renderer envelope message verbatim — `createSurface`
   * / `updateComponents` / `updateDataModel` / `deleteSurface` / `callFunction` / `actionResponse`,
   * unlike `surface_request`/`surface_response` above (which are a narrower, unrelated "ask a
   * structured question, get a value back" primitive with no component tree or data binding — see
   * that variant's own doc, written before A2UI was implemented in this codebase, for the
   * distinction). `message` is typed `unknown` rather than importing `@jini-ai/agentic`'s own message
   * union deliberately: `@jini-ai/protocol` sits below every other package in the dependency graph and
   * must not depend sideways on a feature package for this one variant's shape — the real,
   * structural validation happens where the type IS known, in `@jini-ai/agentic/a2ui`'s own
   * `parseAgentToRendererMessage` on the consuming side. Added for the A2UI build-then-break task;
   * see `examples/reference-web/src/daemon.ts`'s `runA2uiDemo` for the one producer that exists
   * today, and `examples/reference-web/src/A2uiLab.tsx` for the one consumer.
   */
  | { type: 'a2ui'; message: unknown }
  /**
   * One MCP content block withheld from a tool result because it is for the HUMAN, not the model.
   *
   * MCP's own model is that a tool result carries content blocks and the *host* decides which of
   * them reach the model and which are rendered for the person: keeping them in one payload is the
   * protocol, separating them is the host's job. This variant is that separation made explicit on
   * the wire. `@jini-ai/daemon`'s `delegated-tool-bridge.ts` splits a result (see
   * `tool-result-surfaces.ts`) and emits one of these per withheld block, then emits the
   * model-visible remainder as the usual `tool_result`.
   *
   * Why it cannot simply stay in the result: a tool call's return value is definitionally what the
   * model receives, and `@jini-ai/mcp`'s `okResult()` forwards valid MCP content arrays or
   * JSON-stringifies other results into one text block. Either path can expose a confirmation
   * dialog left in the result, handing the model the very token the
   * dialog exists to withhold — after which the model can approve its own destructive action with
   * no human involved. Emitting out-of-band is what makes that structurally impossible rather than
   * merely discouraged.
   *
   * `resource` is typed `unknown` for the same reason `a2ui`'s `message` is: `@jini-ai/protocol`
   * sits below every other package in the dependency graph and must not depend sideways on a
   * feature package for one variant's shape. Structural validation happens where the type IS
   * known — `@jini-ai/ui`'s `parseUIResource` on the consuming side. `toolUseId` correlates the
   * surface with the `tool_use`/`tool_result` pair it was split out of.
   *
   * A chat host renders these by calling `@jini-ai/chat`'s `registerMcpUiSurfaceRenderer()` once;
   * this `type` deliberately matches that renderer's `MCP_UI_EXT_EVENT_NAME`.
   */
  | { type: 'mcp-ui'; toolUseId: string; resource: unknown }
  /**
   * The wall-clock "still working" signal (`@jini-ai/daemon`'s `run-lifecycle.ts` slow-run notice,
   * armed kernel-wide by default): a run has gone `slowRunThresholdMs` with no `emit()`, WITHOUT
   * being finished — a status report, never a termination; the run stays `'running'`.
   *
   * Its own `type` rather than reuse of the pre-existing `'status'` variant above, deliberately: no
   * host in this codebase renders `'status'` events today (verified by reading every consumer of
   * `@jini-ai/chat`'s reducer output — `MessageRow.tsx`/`message-blocks.ts` have no branch for it,
   * and a downstream product's own admin — `assistant-transport.ts`'s `terminalReasonNotice` — builds a `'status'`
   * event the exact same way and it is equally unrendered there). A chat host's generic `ext`
   * escape hatch (`kind: 'ext'`, the fallback every unrecognized `type` already receives from a
   * transport's translation switch) is a rendering path already proven live by this codebase's
   * `mcp-ui`/`a2ui` ext renderers, so a new, distinctly-named `type` here is what actually reaches
   * an operator instead of silently joining `'status'` in an unrendered dead end. The chat shows
   * it as a status until output resumes or the run ends, unless the host registers its own
   * `'slow_running'` ext renderer.
   */
  | { type: 'slow_running'; detail: string }
  /**
   * A message the human sent while this run was going, delivered into the live agent session (see
   * `@jini-ai/daemon`'s `AgentExecutor.sendUserMessage`). Recorded in the run's own stream so every
   * subscriber — and a reload replaying the log — shows it where it happened in the turn. `id` is
   * unique per message, so a renderer can give each one its own slot. Queued and consumed receipts
   * share that id: write acceptance never implies the model has read it. Like `slow_running`, a
   * chat transport hands it on as an `ext` event of the same name.
   */
  | { type: 'user_message'; id: string; text: string; deliveryState?: 'queued' | 'consumed'; via?: MessageRelayVia }
  /** CLI task outcomes, including unconfirmed loss of externally hosted work. */
  | { type: 'background_task'; id: string; status: 'running' | 'completed' | 'failed' | 'stopped' | 'unknown'; taskRunId?: string; description?: string; detail?: string };

/** Monotonic timing relative to the start of this run in the emitting process. */
export interface RunStartupTimingPayload {
  readonly name: string;
  readonly phase: 'start' | 'end' | 'point';
  readonly elapsedMs: number;
  readonly count?: number;
}

/** Observed policies and card receipts contain routing coordinates and fixed decisions only. */
export type RunApprovalEvidence = {
  readonly toolId: string;
  readonly executionId: string;
  readonly toolUseId?: string;
} & (
  | { readonly phase: 'policy'; readonly outcome: 'required' | 'scheduled' }
  | { readonly phase: 'card'; readonly outcome: 'emitted' | 'handed-off' }
  | { readonly phase: 'decision'; readonly outcome: 'approved' | 'declined'; readonly respondedBy?: 'agent' | 'human' }
  | { readonly phase: 'decision'; readonly outcome: 'expired' | 'abandoned' }
);

/** Trace evidence is independent of transitions that open and close the approval wait. */
export interface RunApprovalEvidencePayload {
  readonly id: string;
  readonly evidence: RunApprovalEvidence;
}

/** A run-bound approval wait transition. Carries correlation only and grants no authority. */
export interface RunApprovalWaitPayload {
  readonly id: string;
  readonly pending: boolean;
}

export type RunProtocolEvent =
  | RunEvent<'startup-timing', RunStartupTimingPayload>
  | RunEvent<'approval-wait', RunApprovalWaitPayload>
  | RunEvent<'approval-evidence', RunApprovalEvidencePayload>
  | RunEvent<'start', RunStartPayload>
  /** The host requested a stop. The subsequent end event carries the actual outcome. */
  | RunEvent<'stop-requested', Record<string, never>>
  | RunEvent<'agent', RunAgentPayload>
  | RunEvent<'stdout', RunChunkPayload>
  | RunEvent<'stderr', RunChunkPayload>
  | RunEvent<'error', RunErrorPayload>
  | RunEvent<'end', RunEndPayload>;
/** Text-only FIFO prefix returned to the run's authenticated MCP bridge. */
export interface RelayedUserMessage { readonly id: string; readonly seq: number; readonly text: string }
export type MessageRelayVia = 'tool-result' | 'check_messages';
