import { appendVersionedApiPath } from './provider-url.js';
import { defaultDnsLookup, validateBaseUrlResolved } from './connection-guard.js';
import { DEFAULT_OPENAI_BASE_URL, DEFAULT_OPENAI_MAX_TOKENS, openAiHeaders, type runOpenAiToolTurn } from './openai-chat.js';
import { runOpenAiCompatibleLoop } from './openai-chat-loop.js';
import { runOpenAiCompatibleRequest } from './openai-chat-request.js';
import type { OpenAiMessageParam, OpenAiTurnOptions } from './openai-chat-types.js';

function inputItems(message: OpenAiMessageParam): Record<string, unknown>[] {
  const { role, content } = message;
  if (role === 'tool') return [{ type: 'function_call_output', call_id: message.tool_call_id, output: content }];
  const items: Record<string, unknown>[] = [];
  if (content !== null) items.push({ role, content: typeof content === 'string' ? content : content.map(part =>
    part.type === 'text' ? { type: 'input_text', text: part.text } : { type: 'input_image', image_url: part.image_url.url }) });
  for (const call of message.tool_calls ?? []) {
    items.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments });
  }
  return items;
}

function requestBody(options: OpenAiTurnOptions, messages: readonly OpenAiMessageParam[]) {
  const tools = options.getTools?.({ strict: false }) ?? options.tools ?? [];
  return {
    model: options.model, stream: true, store: false,
    input: messages.flatMap(inputItems),
    max_output_tokens: options.maxTokens ?? DEFAULT_OPENAI_MAX_TOKENS,
    tools: tools.map(tool => ({ type: 'function', strict: false, ...tool.function })),
  };
}

export const runResponsesTurn: typeof runOpenAiToolTurn = async (required, optional = {}) => {
  const options = { ...optional, ...required };
  const baseUrl = options.baseUrl ?? DEFAULT_OPENAI_BASE_URL;
  return runOpenAiCompatibleLoop({ options, request: async ({ messages, emitEnd, hasEnded }) => {
    const check = await validateBaseUrlResolved({ baseUrl, lookup: options.dnsLookup ?? defaultDnsLookup });
    if (check.error) {
      options.onEvent({ type: 'error', message: check.error });
      emitEnd('error');
      return { finishReason: null, toolCalls: [], text: '' };
    }
    return runOpenAiCompatibleRequest({
      url: appendVersionedApiPath({ baseUrl, suffix: '/responses' }),
      headers: openAiHeaders({ apiKey: options.apiKey }, options),
      body: requestBody(options, messages), redactSecretsList: [options.apiKey],
      guardMessageId: 'responses-turn', providerLabel: 'OpenAI Responses', onEvent: options.onEvent, emitEnd, hasEnded,
    }, {
      responses: true,
      ...(check.pinnedAddress && { pinnedAddress: check.pinnedAddress }),
      ...(options.signal && { signal: options.signal }),
      ...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
    });
  } });
};
