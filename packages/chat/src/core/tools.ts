/**
 * @module tools
 *
 * Pure tool-lifecycle derivation shared by any host's tool-call renderer.
 * Deliberately does NOT include the renderer-registry/registration
 * mechanism (`registerToolRenderer`/`getToolRenderer` in OD's
 * `runtime/tool-renderers.ts`) — that is a presentational, React-facing
 * extension point that belongs to `@jini-ai/chat-react` (or
 * `@jini-ai/renderers-react`), not this framework-free package. See
 * archived provenance ledger.
 */
import type { ToolResultEvent, ToolUseEvent } from './events.js';
import type { ToolResultMediaBlock } from "@jini-ai/core/contracts/site/chat-core";


/**
 * The four-state tool-call lifecycle agreed across AG-UI / CopilotKit / LangGraph render props.
 * Chat renderers also receive an unknown state when a successful run leaves a call unconfirmed.
 */
export type ToolStatus = 'inProgress' | 'executing' | 'complete' | 'error' | 'unknown';

/** The render-prop payload a tool-call UI needs, independent of any framework. */
export interface ToolRenderProps {
  status: ToolStatus;
  name: string;
  args: unknown;
  result: string | undefined;
  /** Mirrors `tool_result.isError`. Terminal failures without a `tool_result` surface via `status: 'error'` instead. */
  isError: boolean;
  /** Mirrors `tool_result.media`. `undefined` for the overwhelming majority of tool results, which carry none. */
  media: readonly ToolResultMediaBlock[] | undefined;
}

/**
 * Map a tool call to its AG-UI-style lifecycle status.
 *
 * - `error`     — the tool returned with `isError`.
 * - `complete`  — the tool returned cleanly.
 * - `executing` — no result yet and the run is still streaming.
 * - `unknown`   — some stored assistant turns are missing a trailing `tool_result` even though
 *   the run succeeded. The run outcome does not confirm the individual call. Nor does a result
 *   that says its own outcome is unknown.
 * - `error`     — no result after a run that finished unsuccessfully.
 *
 * @param result - The matching `tool_result` event, if one has arrived.
 * @param runStreaming - Whether the owning run is still emitting events.
 * @param runSucceeded - Whether the (already-terminal) run succeeded. Ignored while `runStreaming` is true.
 * @complexity O(1).
 */
export function deriveToolStatus({ result, runStreaming }: { result: ToolResultEvent | undefined; runStreaming: boolean }, { runSucceeded = false }: { runSucceeded?: (boolean) | undefined } = {}
): ToolStatus {
  if (result?.isError) return 'error';
  if (result) return result.outcome === 'unknown' ? 'unknown' : 'complete';
  if (runStreaming) return 'executing';
  return runSucceeded ? 'unknown' : 'error';
}

/**
 * Project a `tool_use`/`tool_result` pair plus run state into the render-prop
 * shape a tool-call UI consumes.
 *
 * @complexity O(1) — delegates its only branching to {@link deriveToolStatus}.
 */
export function toRenderProps({ use, result, runStreaming }: { use: ToolUseEvent; result: ToolResultEvent | undefined; runStreaming: boolean }, { runSucceeded = false }: { runSucceeded?: (boolean) | undefined } = {}
): ToolRenderProps {
  return {
    status: deriveToolStatus({ result: result, runStreaming: runStreaming }, { runSucceeded: runSucceeded }),
    name: use.name,
    args: use.input,
    result: result?.content,
    isError: result?.isError ?? false,
    media: result?.media,
  };
}
