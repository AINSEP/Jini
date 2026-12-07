import type { ModelBinding } from './model-broker-types.js';

export type WireRecord = Record<string, unknown>;
export interface WireInput { readonly body: unknown; readonly binding: ModelBinding }

export function record(value: unknown): WireRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as WireRecord : undefined;
}

function records(value: unknown, { min = 1, max = 90 }: { min?: number; max?: number } = {}): value is WireRecord[] {
  return Array.isArray(value) && value.length >= min && value.length <= max && value.every(item => record(item) !== undefined);
}

function only(body: WireRecord, keys: readonly string[]): boolean {
  return Object.keys(body).every(key => keys.includes(key));
}

function toolName(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function functionTool(value: unknown): boolean {
  const tool = record(value);
  if (!tool || !toolName(tool.name)) return false;
  if (tool.strict !== undefined && typeof tool.strict !== 'boolean') return false;
  return tool.parameters === undefined || record(tool.parameters) !== undefined;
}

function anthropicTool(tool: WireRecord): boolean {
  if (!only(tool, ['name', 'description', 'input_schema', 'strict', 'cache_control'])) return false;
  if (tool.strict !== undefined && typeof tool.strict !== 'boolean') return false;
  return toolName(tool.name) && record(tool.input_schema) !== undefined;
}

function openAiTool(tool: WireRecord): boolean {
  return only(tool, ['type', 'function']) && tool.type === 'function' && functionTool(tool.function);
}

function googleTools(value: unknown): boolean {
  if (value === undefined) return true;
  if (!records(value, { max: 1 })) return false;
  const tool = value[0]!;
  if (!only(tool, ['functionDeclarations']) || !records(tool.functionDeclarations, { max: 100 })) return false;
  return tool.functionDeclarations.every(functionTool);
}

function nativeOutputLimit({ value, binding }: { value: unknown; binding: ModelBinding }): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= binding.maxOutputTokens;
}

function commonChatBody({ body, binding }: { body: WireRecord; binding: ModelBinding }): boolean {
  return body.stream === true && body.model === binding.model && records(body.messages);
}

function anthropicMessage(message: WireRecord): boolean {
  if (message.role !== 'user' && message.role !== 'assistant') return false;
  return contentBlocks(message.content);
}

function contentBlocks(value: unknown): boolean {
  if (typeof value === 'string') return true;
  if (!records(value, { max: 100 })) return false;
  return value.every(anthropicBlock);
}

function anthropicBlock(block: WireRecord): boolean {
  if (block.type === 'image' || block.type === 'document') return inlineAnthropicSource(record(block.source));
  if (block.type === 'tool_result') return anthropicToolResult(block.content);
  return ['text', 'tool_use', 'thinking', 'redacted_thinking'].some(type => type === block.type);
}

function anthropicToolResult(content: unknown): boolean {
  if (content === undefined || typeof content === 'string') return true;
  if (!records(content, { min: 0, max: 100 })) return false;
  return content.every(block => block.type === 'text'
    || (block.type === 'image' && record(block.source)?.type === 'base64'));
}

function inlineAnthropicSource(source: WireRecord | undefined): boolean {
  // A server-held key must not turn caller-supplied file references into cross-tenant reads.
  return source?.type === 'base64' || source?.type === 'text';
}

export function validateAnthropic({ body, binding }: WireInput): boolean {
  const input = record(body);
  if (!input || !commonChatBody({ body: input, binding })) return false;
  if (!only(input, ['model', 'stream', 'max_tokens', 'messages', 'system', 'tools', 'tool_choice', 'temperature',
    'top_p', 'top_k', 'stop_sequences', 'thinking', 'cache_control'])) return false;
  if (!nativeOutputLimit({ value: input.max_tokens, binding })) return false;
  if (!(input.messages as WireRecord[]).every(anthropicMessage)) return false;
  return input.tools === undefined || (records(input.tools, { max: 100 }) && input.tools.every(anthropicTool));
}

export function validateOpenAi({ body, binding }: WireInput): boolean {
  const input = record(body);
  if (!input || !openAiBody({ input, binding })) return false;
  if (!openAiLimit({ input, binding }) || !includeUsage(input.stream_options)) return false;
  if (input.n !== undefined && input.n !== 1) return false;
  return input.tools === undefined || (records(input.tools, { max: 100 }) && input.tools.every(openAiTool));
}

function openAiBody({ input, binding }: { input: WireRecord; binding: ModelBinding }): boolean {
  if (!commonChatBody({ body: input, binding })) return false;
  if (!only(input, ['model', 'stream', 'max_completion_tokens', 'max_tokens', 'stream_options', 'messages',
    'tools', 'tool_choice', 'parallel_tool_calls', 'n', 'temperature', 'top_p', 'stop', 'reasoning_effort',
    'response_format', 'frequency_penalty', 'presence_penalty', 'seed', 'logit_bias', 'logprobs', 'top_logprobs'])) return false;
  return (input.messages as WireRecord[]).every(openAiMessage);
}

function openAiMessage(message: WireRecord): boolean {
  if (!['developer', 'system', 'user', 'assistant', 'tool', 'function'].some(role => role === message.role)) return false;
  if (message.audio !== undefined) return false;
  const content = message.content;
  if (content == null || typeof content === 'string') return true;
  return records(content, { max: 100 }) && content.every(openAiPart);
}

function openAiPart(part: WireRecord): boolean {
  if (part.type === 'text' || part.type === 'refusal') return true;
  // Only inline images. Neither fetching external URLs nor using provider files is authorized.
  const url = record(part.image_url)?.url;
  return part.type === 'image_url' && typeof url === 'string' && url.startsWith('data:image/');
}

function openAiLimit({ input, binding }: { input: WireRecord; binding: ModelBinding }): boolean {
  if (input.max_tokens !== undefined && input.max_completion_tokens !== undefined) return false;
  const value = input.max_completion_tokens === undefined ? input.max_tokens : input.max_completion_tokens;
  return nativeOutputLimit({ value, binding });
}

function includeUsage(value: unknown): boolean {
  const options = record(value);
  return options?.include_usage === true && only(options, ['include_usage']);
}

function googleConfig({ value, binding }: { value: unknown; binding: ModelBinding }): boolean {
  const config = record(value);
  if (!config || !nativeOutputLimit({ value: config.maxOutputTokens, binding })) return false;
  if (config.candidateCount !== undefined && config.candidateCount !== 1) return false;
  return only(config, ['maxOutputTokens', 'candidateCount', 'temperature', 'topP', 'topK', 'stopSequences',
    'responseMimeType', 'responseSchema', 'responseJsonSchema', 'seed', 'presencePenalty', 'frequencyPenalty']);
}

export function validateGoogle({ body, binding }: WireInput): boolean {
  const input = record(body);
  if (!input || !records(input.contents) || !input.contents.every(googleContent)) return false;
  if (!only(input, ['contents', 'systemInstruction', 'tools', 'toolConfig', 'generationConfig', 'safetySettings'])) return false;
  if (input.systemInstruction !== undefined && !googleContent(input.systemInstruction)) return false;
  return googleTools(input.tools) && googleConfig({ value: input.generationConfig, binding });
}

function googleContent(value: unknown): boolean {
  const content = record(value);
  if (!content || !records(content.parts, { max: 100 })) return false;
  return content.parts.every(googlePart);
}

function googlePart(part: WireRecord): boolean {
  if (!only(part, ['text', 'inlineData', 'functionCall', 'functionResponse', 'thought', 'thoughtSignature'])) return false;
  if (part.inlineData !== undefined && !googleInlineImage(part.inlineData)) return false;
  const result = record(part.functionResponse);
  return result?.parts === undefined || googleResultParts(result.parts);
}

function googleResultParts(parts: unknown): boolean {
  return records(parts, { max: 100 }) && parts.every(item => only(item, ['inlineData']) && googleInlineImage(item.inlineData));
}

function googleInlineImage(value: unknown): boolean {
  const inline = record(value);
  const mimeType = inline?.mimeType;
  return typeof mimeType === 'string' && mimeType.startsWith('image/') && typeof inline?.data === 'string';
}
