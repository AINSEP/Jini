/**
 * @module continue-notices
 *
 * Pure rules for the two "carry on" prompts a transcript can show: "Continue in new chat" once the
 * context has grown large, and "Continue" when a run stopped at its tool-step budget. The pane only
 * renders what these decide.
 */
import type { ChatMessage } from './messages.js';
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import { isTerminalRunStatus } from './messages.js';
import { MAX_TOOL_TURNS_REASON } from './run-events/entry.js';

/** Input tokens at which a long chat first suggests a new one. Also the transcript's context-warning default. */
export const CONTEXT_CONTINUE_FIRST_TOKENS = 200_000;
/** The suggestion returns after each further this-many input tokens (250k, 300k, ...). */
export const CONTEXT_CONTINUE_STEP_TOKENS = 50_000;

/**
 * Which notice level an input-token count has reached: 0 below the first threshold, then 1 at 200k,
 * 2 at 250k, 3 at 300k and so on. A dismissed level stays dismissed until a higher one is reached.
 * @example contextContinueLevel({ inputTokens: 249_999 }) // 1
 */
export function contextContinueLevel({ inputTokens }: { inputTokens: number }, _options = {}): number {
  if (!Number.isFinite(inputTokens) || inputTokens < CONTEXT_CONTINUE_FIRST_TOKENS) return 0;
  return 1 + Math.floor((inputTokens - CONTEXT_CONTINUE_FIRST_TOKENS) / CONTEXT_CONTINUE_STEP_TOKENS);
}

/** How much context this usage snapshot represents, including tokens served from or written to cache. */
export function usageContextInputTokens({ event }: { event: AgentEvent | undefined }): number | undefined {
  if (event?.kind !== 'usage') return undefined;
  const { inputTokens, cacheReadTokens, cacheWriteTokens } = event;
  if ((inputTokens ?? cacheReadTokens ?? cacheWriteTokens) === undefined) return undefined;
  return (inputTokens ?? 0) + separateCacheReadTokens(event) + (cacheWriteTokens ?? 0);
}

function separateCacheReadTokens(event: Extract<AgentEvent, { kind: 'usage' }>): number {
  if (event.inputIncludesCacheRead && event.inputTokens !== undefined) return 0;
  return event.cacheReadTokens ?? 0;
}

/** The most recent reported input-token count in the conversation, or 0 when none was reported. @complexity O(n) over messages' events. */
export function latestInputTokens({ messages }: { messages: readonly ChatMessage[] }, _options = {}): number {
  for (let m = messages.length - 1; m >= 0; m -= 1) {
    const events = messages[m]?.events ?? [];
    for (let e = events.length - 1; e >= 0; e -= 1) {
      const tokens = usageContextInputTokens({ event: events[e] });
      if (tokens !== undefined) return tokens;
    }
  }
  return 0;
}

/** The id of the last message when it is a finished assistant turn that stopped at the tool-step cap, else `null`. */
export function toolTurnCapMessageId({ messages }: { messages: readonly ChatMessage[] }, _options = {}): string | null {
  const last = messages[messages.length - 1];
  if (last?.role !== 'assistant' || !isTerminalRunStatus({ status: last.runStatus })) return null;
  const capped = (last.events ?? []).some(event => event.kind === 'status' && event.code === MAX_TOOL_TURNS_REASON);
  return capped ? last.id : null;
}
