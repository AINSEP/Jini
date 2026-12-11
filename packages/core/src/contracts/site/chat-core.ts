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
  | {
      readonly type: 'image'; readonly mimeType: string; readonly data: string;
      /** Optional caption and alt text (e.g. the media item's title). */
      readonly title?: string;
      /** Optional link to the full file; the renderer only links a safe (http(s) or same-site) target. */
      readonly href?: string;
    };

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
      label: string;
      detail?: string;
      code?: string;
      /** Structured fields for a coded status (e.g. `api_retry`'s attempt numbers). See `run-activity.ts`. */
      data?: Readonly<Record<string, string | number>>;
    }
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool_use'; id: string; name: string; input: unknown;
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
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      /** True for runtimes whose input total already counts cache hits. */
      inputIncludesCacheRead?: true;
      costUsd?: number;
      /** CLI session snapshot, persisted in events_json; reconciled across turns before display. */
      cumulativeCostUsd?: number;
      costSessionId?: string;
      durationMs?: number;
      stopReason?: string;
    }
  | { kind: 'raw'; line: string }
  | { kind: 'ext'; name: string; data: unknown };
