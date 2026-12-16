import type { ChatMessage } from "../messages.js";

import type { AcceptedRunRequest, DurableRun } from "./ports.js";
import type { AgentPluginUsage } from "../agent-plugin-chat-state.js";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";
import { canonicalJson, isCutToolInput, standInToolId, toolInputIdentity } from "../persisted-events.js";

export const CONTINUATION_DIVIDER = "\n\n---\n\nContinued\n\n";
export const UNKNOWN_MUTATION_ERROR = "This operation may already be done. Its earlier outcome is unknown; verify the current state before repeating it.";

/** Object-key order and a new tool-use id must not turn the same mutation into a new operation. */
export function canonicalToolInput({ value }: { value: unknown }, _optional = {}): string {
  return canonicalJson(value);
}

function delegatedCall(event: Extract<AgentEvent, { kind: "tool_use" }>): { toolId: string; input: unknown } {
  const input = event.input as { toolId?: unknown; input?: unknown } | null;
  if (/execute.*delegated_tool/.test(event.name)) {
    if (input && typeof input.toolId === "string") return { toolId: input.toolId, input: input.input };
    // A stand-in replaced the whole wrapper input but kept its toolId; its `input` is unknown.
    const toolId = standInToolId(input);
    if (toolId !== undefined) return { toolId, input: event.input };
  }
  return { toolId: event.name, input: event.input };
}

/** Results that settle their call. An outcome-unknown result does not: the call may have run. */
function settledResults({ events }: { events: readonly AgentEvent[] }, _optional = {}): Map<string, AgentEvent> {
  return new Map(events.flatMap((event) => event.kind === "tool_result" && event.outcome !== "unknown" ? [[event.toolUseId, event] as const] : []));
}

export function hasUnknownToolCall(
  { events, toolId, input }: { events: readonly AgentEvent[]; toolId: string; input: unknown }, _optional = {},
): boolean {
  const completed = settledResults({ events }, {});
  const identity = toolInputIdentity(input);
  return events.some((event) => {
    if (event.kind !== "tool_use" || completed.has(event.id)) return false;
    // The read-only gateway either reads or refuses before execution; neither can leave a mutation.
    if (/execute_readonly_delegated_tool$/.test(event.name)) return false;
    const call = delegatedCall(event);
    if (call.toolId !== toolId) return false;
    // A saved input cut for storage (persisted-events.ts) no longer says which input ran, so it
    // matches every call to the same tool: an unknown outcome must never be treated as safe.
    // Cutting the wrapper's own strings counts too, so check the whole saved input.
    if (isCutToolInput(event.input)) return true;
    return toolInputIdentity(call.input) === identity;
  });
}

function toolHistory(events: readonly AgentEvent[]): string {
  const results = settledResults({ events }, {});
  return events.filter((event) => event.kind === "tool_use").map((event) => {
    const result = results.get(event.id);
    return JSON.stringify({ call: delegatedCall(event), result: result ?? "OUTCOME UNKNOWN: verify state before repeating" });
  }).join("\n");
}

/** The accepted browser state predates this turn's Ask answer. A replacement attempt must
 * carry the latest saved decision, including Skip, instead of asking from that frozen state.
 * Scan backwards so recovery markers and unrelated extensions cannot hide the last answer.
 */
function latestAgentPluginState(
  { events, conversationId, accepted }: { events: readonly AgentEvent[]; conversationId: string; accepted: unknown }, _optional = {},
): unknown {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (event.kind !== "ext" || event.name !== "agent_plugins") continue;
    const usage = event.data as AgentPluginUsage | undefined;
    if (usage?.conversationId === conversationId && usage.state) return usage.state;
  }
  return accepted;
}

function continuationPrompt(
  { run, native, acceptedPrompt, events }: { run: DurableRun; native: boolean; acceptedPrompt: unknown; events: readonly AgentEvent[] }, _optional = {},
): string {
  // Native sessions may have disappeared on deploy. Reconstruction includes the saved answer
  // and tool results for every runtime; completed side effects must never be silently repeated.
  const transcript = run.transcript.map((message) => `${message.role}: ${message.content}`).join("\n\n");
  return [
    "Continue the interrupted answer from the saved work below. Preserve completed work. Do not repeat completed mutations.",
    "Omission markers in the saved work are system housekeeping, not user content; do not mention them to the user or infer a user disclosure from them.",
    "Calls without a result have an unknown outcome: inspect current state before any retry. Expired plans or approvals must be re-planned and re-approved; never reuse them.",
    "Never re-ask a pending question in this turn. The interrupted segment remains visible; append the continuation.",
    `Accepted task:\n${String(acceptedPrompt ?? "")}`,
    native ? "Native session is confirmed; continue its saved task." : `Saved conversation:\n${transcript}`,
    `Saved partial answer:\n${run.message.content}`,
    `Saved tool calls and results:\n${toolHistory(events)}`,
  ].join("\n\n");
}

/** Reconstruct one attempt from the accepted task and its saved work, including plugin consent.
 * Returns a new request without changing the accepted input or transcript; invalid context JSON throws.
 * @complexity O(e + t) time/space in saved events and transcript text; no external effects.
 */
export function continuationRequest(
  { run, native }: { run: DurableRun; native: boolean }, _optional = {},
): AcceptedRunRequest {
  const original = JSON.parse(run.request.contextRef) as Record<string, unknown>;
  const events = run.message.events ?? [];
  const agentPluginState = latestAgentPluginState({ events, conversationId: run.conversationId, accepted: original.agentPluginState }, {});
  const prompt = continuationPrompt({ run, native, acceptedPrompt: original.prompt, events }, {});
  return {
    ...run.request,
    contextRef: JSON.stringify({ ...original, prompt, conversationId: run.conversationId,
      ...(agentPluginState === undefined ? {} : { agentPluginState }),
      assistantMessageId: run.messageId, principalId: run.principalId,
      recoveryMode: native ? "native" : "reconstruction", recoverySessionId: native ? run.sessionId : undefined,
      // Old attachment claims have been consumed. Saved transcript/tool results carry their
      // observations; attempting to claim the same ids again would fail before execution.
      attachmentIds: [],
    }),
  };
}

/** Latest matching event, with an ES2022-compatible reverse scan.
 * @complexity O(e) time for e saved events, O(1) space, no effects. */
export function lastIndexWhere({ events, match }: { events: readonly AgentEvent[]; match: (event: AgentEvent) => boolean }): number {
  for (let index = events.length - 1; index >= 0; index--) if (match(events[index]!)) return index;
  return -1;
}

/** Copy saved work; legacy content without a text event must survive recovery. */
export function savedWork({ message }: { message: Pick<ChatMessage, 'events' | 'content'> }): AgentEvent[] {
  const saved = [...(message.events ?? [])];
  if (!saved.some(event => event.kind === 'text') && message.content) saved.unshift({ kind: 'text', text: message.content });
  return saved;
}
