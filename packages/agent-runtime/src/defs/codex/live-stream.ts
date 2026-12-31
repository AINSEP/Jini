import { imageReceipt } from './generated-image.js';
import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { CodexReplyUsage } from './live-usage.js';

const ITEM_TYPES: Readonly<Record<string, string>> = {
  agentMessage: 'agent_message', commandExecution: 'command_execution',
  fileChange: 'file_change', mcpToolCall: 'mcp_tool_call', webSearch: 'web_search',
};

function imageFrame(type: string, data: Frame): Frame[] {
  const receipt = type === 'item.completed' && imageReceipt(data);
  return receipt ? [{ type, item: { ...receipt, type: 'image_generation' } }] : [];
}

function itemFrame(type: string, { item }: Frame, streamed: ReadonlySet<unknown>): Frame[] {
  const data = item as Frame | undefined;
  if (data?.type === 'imageGeneration') return imageFrame(type, data);
  const itemType = ITEM_TYPES[String(data?.type)];
  if (!data || !itemType) return [];
  // Agent text already reached the exec parser as deltas.
  if (itemType === 'agent_message' && (type === 'item.started' || streamed.has(data.id))) return [];
  return [{ type, item: { ...data, type: itemType, exit_code: data.exitCode, aggregated_output: data.aggregatedOutput } }];
}

function completedFrame(usage: CodexReplyUsage | undefined): Frame {
  const sum = usage?.sum ?? {};
  return { type: 'turn.completed', last_call_input_tokens: usage?.lastCallInputTokens, usage: {
    input_tokens: sum.inputTokens, output_tokens: sum.outputTokens, total_tokens: sum.totalTokens,
    cached_input_tokens: sum.cachedInputTokens, reasoning_output_tokens: sum.reasoningOutputTokens,
  } };
}

export function codexLiveFrames(method: unknown, params: Frame, usage: CodexReplyUsage | undefined, streamed: Set<unknown>): Frame[] {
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
      return [completedFrame(usage)];
    }
    default: return [];
  }
}
