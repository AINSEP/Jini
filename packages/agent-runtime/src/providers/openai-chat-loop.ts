import type { OpenAiCompatibleRequestOutcome, OpenAiMessageParam, OpenAiTurnEndReason, OpenAiTurnEvent, OpenAiTurnOptions, OpenAiTurnResult } from './openai-chat-types.js';
import { createTurnEndGuard, providerEndEvent } from './turn-end-guard.js';
import { failEmptyReply } from './empty-reply.js';
import { toolLoopVerdict, providerToolLoopExitReason } from './tool-loop-verdict.js';
import { buildOpenAiAssistantToolCalls, executeOpenAiToolCalls, buildOpenAiAssistantToolCallMessage, buildOpenAiToolExchangeMessages } from './openai-chat-tool-results.js';

type Request = (input: {
  messages: readonly OpenAiMessageParam[];
  emitEnd: (reason: OpenAiTurnEndReason) => void;
  hasEnded: () => boolean;
}) => Promise<OpenAiCompatibleRequestOutcome>;

/** OpenAI and Azure share continuation and tool-result ordering; each adapter owns its request/retry state. */
export async function runOpenAiCompatibleLoop({ options, request }: {
  options: Pick<OpenAiTurnOptions, 'messages' | 'executeTool' | 'onEvent' | 'maxToolTurns' | 'signal'>; request: Request;
}, toolResultOptions: Parameters<typeof executeOpenAiToolCalls>[1] = {}): Promise<OpenAiTurnResult> {
  const maxToolTurns = options.maxToolTurns ?? 100;
  const executeTool = options.executeTool;
  const endGuard = createTurnEndGuard<OpenAiTurnEvent>({ onEvent: options.onEvent, makeEndEvent: providerEndEvent });
  const emitEnd = endGuard.emitEnd;
  let messages = options.messages.slice();
  let toolTurns = 0;
  let lastFinishReason: string | null = null;

  while (true) {
    const outcome = await request({ messages, emitEnd, hasEnded: endGuard.hasEnded });
    lastFinishReason = outcome.finishReason;
    failEmptyReply({ reply: { ...outcome, reason: outcome.finishReason }, toolTurns, guard: endGuard, onEvent: options.onEvent });
    const verdict = toolLoopVerdict({ ended: endGuard.hasEnded(), hasExecutor: Boolean(executeTool), exitReason: () => providerToolLoopExitReason({ requestsTools: outcome.finishReason === 'tool_calls', toolCallCount: outcome.toolCalls.length, toolTurns, maxToolTurns }, { finishReason: outcome.finishReason }) });
    if (verdict.stop || !executeTool) {
      if (verdict.emit) emitEnd(verdict.emit);
      break;
    }
    toolTurns += 1;
    const assistantToolCalls = buildOpenAiAssistantToolCalls({ toolCalls: outcome.toolCalls });
    const batch = await endGuard.runTools(options.signal, executeTool, guarded =>
      executeOpenAiToolCalls({ executeTool: guarded, calls: outcome.toolCalls, onEvent: options.onEvent }, toolResultOptions));
    if (!batch) return { finishReason: lastFinishReason, toolTurns };
    const { toolResultMessages, followUpParts } = batch;
    messages = [
      ...messages,
      buildOpenAiAssistantToolCallMessage({ text: outcome.text, toolCalls: assistantToolCalls }),
      ...buildOpenAiToolExchangeMessages({ toolResultMessages, followUpParts }),
    ];
  }
  return { finishReason: lastFinishReason, toolTurns };
}
