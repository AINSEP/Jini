import type { TurnEndReason } from './turn-end-guard.js';
import type { ProviderToolCall } from './tool-turn-types.js';
/**
 * @file The stop decision every provider's tool loop makes once a request settles, shared so the
 * five loops (Anthropic, Azure, Google, Ollama, OpenAI) cannot drift apart.
 */

/** What a tool loop does after one request: stop (emitting `emit` as the end reason when set), or
 *  run the requested tools when `stop` is false. */
interface ToolLoopVerdict<R extends string> {
  readonly stop: boolean;
  readonly emit: R | 'stop' | null;
}

/**
 * A turn that already ended mid-request stops with nothing more to emit. Otherwise the provider's
 * own exit reason stops it, and so does a missing executor: pending tool calls were already emitted
 * as `tool_use` events, so with nothing to run them the turn ends with `'stop'` rather than
 * silently retrying forever. `exitReason` is only consulted for a turn that has not ended.
 * A tool-turn limit only applies when tools can actually execute; provider errors still win.
 */
export function toolLoopVerdict<R extends string>(
  { ended, hasExecutor, exitReason }: { ended: boolean; hasExecutor: boolean; exitReason: () => R | null }, _optional: Record<string, never> = {},
): ToolLoopVerdict<R> {
  if (ended) return { stop: true, emit: null };
  const reason = exitReason();
  // Preserve the pre-extraction missing-executor precedence without hiding Google's empty-turn errors.
  const emit = !hasExecutor && (reason === null || reason === 'max_tool_turns') ? 'stop' : reason;
  return { stop: emit !== null, emit };
}

/** Providers supply their own tool-request signal; only nonempty requests spend tool turns. */
export function providerToolLoopExitReason({ requestsTools, toolCallCount, toolTurns, maxToolTurns }: { requestsTools: boolean; toolCallCount: number; toolTurns: number; maxToolTurns: number }, { finishReason }: { finishReason?: string | null } = {}): Extract<TurnEndReason, 'stop' | 'max_tool_turns' | 'output_limit'> | null {
  // A budget stop wins over any parsed tool arguments: they may have been cut off.
  if (finishReason === 'length' || finishReason?.toLowerCase() === 'max_tokens') return 'output_limit';
  if (!requestsTools || toolCallCount === 0) return 'stop';
  return toolTurns >= maxToolTurns ? 'max_tool_turns' : null;
}

/** Synchronous ordered notices; each caller owns its provider-specific end gate. */
export function emitPendingToolUseEvents({ toolCalls, onEvent }: { toolCalls: readonly ProviderToolCall[]; onEvent: (event: { type: 'tool_use'; id: string; name: string; input: unknown }) => void }, _options = {}): void {
  for (const call of toolCalls) onEvent({ type: 'tool_use', id: call.id, name: call.name, input: call.input });
}

export function publishToolLoopExit(
  { verdict, emitEnd, ...pending }: Parameters<typeof emitPendingToolUseEvents>[0] & {
    verdict: ToolLoopVerdict<TurnEndReason>; emitEnd: (reason: TurnEndReason) => void;
  }, _options = {},
): void {
  if (verdict.emit === 'stop' || verdict.emit === 'max_tool_turns') emitPendingToolUseEvents(pending);
  if (verdict.emit) emitEnd(verdict.emit);
}
