import type { ModelBinding, NativeModelProtocol } from './model-broker-types.js';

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

function nativeOutputLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

type ChatBody = WireRecord & { stream: true; model: string; messages: WireRecord[] };

function commonChatBody(body: WireRecord): body is ChatBody {
  return body.stream === true && typeof body.model === 'string' && records(body.messages);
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

type ParsedChat = { readonly body: ChatBody; readonly model: string; readonly maxOutputTokens: number };
export type ParsedModelBrokerRequest =
  | (ParsedChat & { readonly protocol: 'anthropic' | 'openai' })
  | { readonly protocol: 'google'; readonly body: WireRecord; readonly maxOutputTokens: number };

function parseAnthropic(input: WireRecord): ParsedChat | undefined {
  if (!commonChatBody(input)) return undefined;
  if (!only(input, ['model', 'stream', 'max_tokens', 'messages', 'system', 'tools', 'tool_choice', 'temperature',
    'top_p', 'top_k', 'stop_sequences', 'thinking', 'cache_control'])) return undefined;
  if (!nativeOutputLimit(input.max_tokens) || !input.messages.every(anthropicMessage)) return undefined;
  if (!validTools(input.tools, anthropicTool)) return undefined;
  return { body: input, model: input.model, maxOutputTokens: input.max_tokens };
}

function validTools(value: unknown, validate: (tool: WireRecord) => boolean): boolean {
  return value === undefined || (records(value, { max: 100 }) && value.every(validate));
}

function parseOpenAi(input: WireRecord): ParsedChat | undefined {
  if (!openAiBody(input)) return undefined;
  const limit = openAiLimit(input);
  if (limit === undefined || !includeUsage(input.stream_options)) return undefined;
  if (input.n !== undefined && input.n !== 1) return undefined;
  if (!validTools(input.tools, openAiTool)) return undefined;
  return { body: input, model: input.model, maxOutputTokens: limit };
}

function openAiBody(input: WireRecord): input is ChatBody {
  if (!commonChatBody(input)) return false;
  if (!only(input, ['model', 'stream', 'max_completion_tokens', 'max_tokens', 'stream_options', 'messages',
    'tools', 'tool_choice', 'parallel_tool_calls', 'n', 'temperature', 'top_p', 'stop', 'reasoning_effort',
    'response_format', 'frequency_penalty', 'presence_penalty', 'seed', 'logit_bias', 'logprobs', 'top_logprobs'])) return false;
  return input.messages.every(openAiMessage);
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

function openAiLimit(input: WireRecord): number | undefined {
  // Conflicting limit fields leave the actual upstream cap ambiguous.
  if (input.max_tokens !== undefined && input.max_completion_tokens !== undefined) return undefined;
  const value = input.max_completion_tokens ?? input.max_tokens;
  return nativeOutputLimit(value) ? value : undefined;
}

function includeUsage(value: unknown): boolean {
  const options = record(value);
  return options?.include_usage === true && only(options, ['include_usage']);
}

function googleConfig(value: unknown): number | undefined {
  const config = record(value);
  if (!config || !nativeOutputLimit(config.maxOutputTokens)) return undefined;
  if (config.candidateCount !== undefined && config.candidateCount !== 1) return undefined;
  if (!only(config, ['maxOutputTokens', 'candidateCount', 'temperature', 'topP', 'topK', 'stopSequences',
    'responseMimeType', 'responseSchema', 'responseJsonSchema', 'seed', 'presencePenalty', 'frequencyPenalty'])) return undefined;
  return config.maxOutputTokens;
}

function parseGoogle(input: WireRecord): ParsedModelBrokerRequest | undefined {
  if (!records(input.contents) || !input.contents.every(googleContent)) return undefined;
  if (!only(input, ['contents', 'systemInstruction', 'tools', 'toolConfig', 'generationConfig', 'safetySettings'])) return undefined;
  if (input.systemInstruction !== undefined && !googleContent(input.systemInstruction)) return undefined;
  const limit = googleConfig(input.generationConfig);
  if (limit === undefined || !googleTools(input.tools)) return undefined;
  return { protocol: 'google', body: input, maxOutputTokens: limit };
}

/** Parse a decoded request body for routing. Grant admission and bound validation still run before dispatch. */
export function parseModelBrokerRequest({ protocol, body }: { protocol: NativeModelProtocol; body: unknown }): ParsedModelBrokerRequest | undefined {
  const input = record(body);
  if (!input) return undefined;
  // Google puts the model in the URL; its body carries only the output limit.
  if (protocol === 'google') return parseGoogle(input);
  const chat = protocol === 'anthropic' ? parseAnthropic(input) : parseOpenAi(input);
  return chat ? { protocol, ...chat } : undefined;
}

function validateBound(protocol: NativeModelProtocol, { body, binding }: WireInput): boolean {
  const parsed = parseModelBrokerRequest({ protocol, body });
  return parsed !== undefined && parsed.maxOutputTokens <= binding.maxOutputTokens
    && (parsed.protocol === 'google' || parsed.model === binding.model);
}

export function validateAnthropic(input: WireInput): boolean { return validateBound('anthropic', input); }
export function validateOpenAi(input: WireInput): boolean { return validateBound('openai', input); }
export function validateGoogle(input: WireInput): boolean { return validateBound('google', input); }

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
