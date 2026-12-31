/**
 * @file The generic run-event vocabulary a chat surface renders, as a type-only contract. Moved here
 * from `@jini-ai/chat/core`'s `events.ts` (which re-exports it) so hosts and other engine packages
 * can name the event shape without importing the chat package. This is the *display-layer* event
 * shape — narrower than `@jini-ai/protocol`'s `RunAgentPayload` (the wire-level per-chunk
 * protocol), and intentionally decoupled from it: a host's transport adapter is responsible for
 * reducing wire deltas (`text_delta`, `thinking_delta`, `tool_input_delta`, ...) into the
 * persisted/renderable `AgentEvent` items below before handing them to chat-core's pure helpers.
 * See archived provenance ledger for the provenance of this split and why chat-core does not
 * itself depend on `@jini-ai/protocol`.
 */

/** One renderable tool-result block. The daemon derives its projector arms from this union;
 * transports still validate protocol input before constructing display events. */
export type ToolResultMediaBlock =
  | { readonly type: 'text'; readonly text: string }
  | ToolResultInlineImage
  | ToolResultImageReference;

/** An image whose bytes travel inside the event, base64-encoded. */
export interface ToolResultInlineImage {
  readonly type: 'image'; readonly mimeType: string; readonly data: string;
  readonly url?: never;
  /** Optional caption and alt text (e.g. the media item's title). */
  readonly title?: string;
  /** Optional link to the full file; the renderer only links a safe (http(s) or same-site) target. */
  readonly href?: string;
}

/**
 * An image the daemon saved to the host's media store when the event was emitted, so the event
 * carries only where to load it. A screenshot-heavy run otherwise moves every image as a base64
 * string through the event log, the wire, the client's parser and every saved copy of the events.
 * `url` is an http(s) URL or a same-site path (`/…`); the renderer loads nothing else.
 */
export interface ToolResultImageReference {
  readonly type: 'image'; readonly mimeType: string; readonly url: string;
  readonly data?: never;
  /** Size of the saved image in bytes. */
  readonly byteLength?: number;
  readonly title?: string;
  readonly href?: string;
}

/**
 * A single renderable unit of agent output. Covers every generic variant a
 * chat surface needs — status/text/thinking/tool lifecycle/usage/raw — plus
 * an `ext` escape hatch so a host can carry its own product-specific event
 * kinds (e.g. an OD `live_artifact` or `plugin_candidate` notification)
 * through the same envelope without this package knowing about them.
 */
export type AgentEvent =
  | {
      kind: 'status';
      failure?: import('../../failure-record.js').FailureRecord;
      label: string;
      detail?: string;
      code?: string;
      /** Structured fields for a coded status (e.g. `api_retry`'s attempt numbers). See `run-activity.ts`. */
      data?: Readonly<Record<string, string | number>>;
    }
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool_use'; id: string; name: string; input: unknown;
      /** ID of the earlier tool call this explicitly replaces, for transcript display. */
      retryOf?: string;
      /** Optional title from the host's admitted tool metadata, never from call arguments. */
      title?: string;
      bridgeCall?: { name: string; input: unknown; buffered?: boolean }; toolOrigin?: 'bridge' }
  | {
      kind: 'tool_result';
      toolUseId: string;
      content: string;
      isError: boolean;
      /** Typed media (currently just images) a renderer may show directly. Absent for the
       *  overwhelming majority of tool results, which carry none. */
      media?: readonly ToolResultMediaBlock[];
      /** Set when the call may or may not have run (its tool RPC connection broke after sending).
       *  Such a result does not complete the call: a repeat must verify state first. */
      outcome?: 'unknown';
    }
  | {
      kind: 'usage';
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
      costUsd?: number;
      /** CLI session snapshot, persisted in events_json; reconciled across turns before display. */
      cumulativeCostUsd?: number;
      /** Summary deltas in non-dollar units, kept separate from costUsd. */
      costs?: { amount: number; currency: string }[];
      usageId?: string;
      sessionCost?: { amount: number; currency: string };
      costSessionId?: string;
      durationMs?: number;
      stopReason?: string;
      /** The token counts can cover earlier replies too: show them labelled, don't add them up across replies. */
      includesEarlierTurns?: boolean;
      /** `inputTokens` adds up several model calls, so it is not the context size. */
      inputSumsModelCalls?: boolean;
      /** Input tokens of the reply's last model call, when reported: how full the context is. */
      lastCallInputTokens?: number;
      /** Reported context occupancy in tokens, separate from billable usage. */
      contextUsedTokens?: number;
    }
  | { kind: 'raw'; line: string }
  | { kind: 'ext'; name: string; data: unknown };

/** Local, optional chat observation. No history, credentials, tool inputs or answer rights
 * are needed to attach an observer to a pane. One sink follows one subscription generation. */
export type ChatTurnStatus = 'running' | 'interrupted' | 'disconnected' | 'succeeded' | 'failed' | 'canceled';

export type ChatRunUpdate =
  | { kind: 'accepted'; runId: string }
  | { kind: 'conversation'; conversationId: string }
  | { kind: 'event'; event: AgentEvent }
  | { kind: 'projection'; events: readonly AgentEvent[]; content?: string }
  | { kind: 'state'; status: ChatTurnStatus }
  | { kind: 'duplicate' };

export interface ObservedChatPane {
  conversationId(): string | null;
  sendPrompt(text: string): Promise<void>;
}

export interface ObservedChatRun {
  pane?: ObservedChatPane | undefined;
  conversationId?: string | null | undefined;
  attemptId?: string | undefined;
  /** Detaching a subscription does not stop its run. */
  signal: AbortSignal;
  stop(): Promise<void>;
  fetchStatus(runId: string): Promise<ChatTurnStatus | 'queued' | null>;
}

export type ChatRunSink = (update: ChatRunUpdate) => void;
export interface ChatObserver {
  mount(pane: ObservedChatPane): () => void;
  start(run: ObservedChatRun): ChatRunSink;
}

/** IDs are unique per presentation within a source. Binding and redemption data stay with the owner. */
export interface PendingApproval {
  id: string;
  runId?: string;
  conversationId?: string;
  title?: string;
  choices: readonly string[];
  checkboxIds?: readonly string[];
  expiresAt?: number;
  humanOnly?: boolean;
  agentMayConfirm?: boolean;
}
export interface ApprovalAnswer {
  id: string;
  decision: string;
  picks?: readonly string[];
}
export interface AnswerReceipt { accepted: boolean; code?: string; message?: string }
export interface ApprovalSource {
  source: string;
  list(): Promise<readonly PendingApproval[]>;
  answer(input: ApprovalAnswer): Promise<AnswerReceipt>;
  subscribe?(changed: () => void): () => void;
}
