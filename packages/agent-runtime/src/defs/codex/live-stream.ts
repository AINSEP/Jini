import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';

const ITEM_TYPES: Readonly<Record<string, string>> = {
  agentMessage: 'agent_message', commandExecution: 'command_execution',
  fileChange: 'file_change', mcpToolCall: 'mcp_tool_call', webSearch: 'web_search',
};

function itemFrame(type: string, { item }: Frame, streamed: ReadonlySet<unknown>): Frame[] {
  const data = item as Frame | undefined;
  const itemType = ITEM_TYPES[String(data?.type)];
  if (!data || !itemType) return [];
  // Agent text already reached the exec parser as deltas.
  if (itemType === 'agent_message' && (type === 'item.started' || streamed.has(data.id))) return [];
  return [{ type, item: { ...data, type: itemType, exit_code: data.exitCode, aggregated_output: data.aggregatedOutput } }];
}

export function codexLiveFrames(method: unknown, params: Frame, usage: Frame, streamed: Set<unknown>): Frame[] {
  switch (method) {
    case 'item/agentMessage/delta':
      streamed.add(params.itemId);
      return [{ type: 'agent_message.delta', delta: params.delta, itemId: params.itemId }];
    case 'turn/started': return [{ type: 'turn.started' }];
    case 'item/started': return itemFrame('item.started', params, streamed);
    case 'item/completed': return itemFrame('item.completed', params, streamed);
    case 'turn/completed': {
      const turn = params.turn as Frame;
      if (turn.status === 'failed') return [{ type: 'turn.failed', error: turn.error }];
      return [{ type: 'turn.completed', usage: {
        input_tokens: usage.inputTokens, output_tokens: usage.outputTokens,
        cached_input_tokens: usage.cachedInputTokens, reasoning_output_tokens: usage.reasoningOutputTokens,
      } }];
    }
    default: return [];
  }
}
