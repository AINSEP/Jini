import { describe, expect, it } from 'vitest';
import { validateAnthropic, validateGoogle, validateOpenAi } from '../model-broker-validate.js';
import { parseModelBrokerRequest } from '../model-broker.js';
import { chatBody, fixture } from './model-broker-fixture.js';

const binding = (protocol: 'anthropic' | 'openai' | 'google') => fixture({ binding: { protocol } }).binding;

const openaiBody = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({ ...chatBody, ...patch });
const openaiTool = (tool: Record<string, unknown>): Record<string, unknown> => openaiBody({ tools: [tool] });
const openAi = (body: unknown): boolean => validateOpenAi({ body, binding: binding('openai') });

const anthropicBody = { model: 'bound-model', stream: true, max_tokens: 30, messages: [{ role: 'user', content: 'hi' }] };
const anthropicTool = (tool: Record<string, unknown>): Record<string, unknown> => ({ ...anthropicBody, tools: [tool] });
const anthropic = (body: unknown): boolean => validateAnthropic({ body, binding: binding('anthropic') });

const googleBody = { contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 30 } };
const googleWith = (patch: Record<string, unknown>): Record<string, unknown> => ({ ...googleBody, ...patch });
const googleResponse = (parts: unknown): Record<string, unknown> =>
  googleWith({ contents: [{ role: 'user', parts: [{ functionResponse: { parts } }] }] });
const google = (body: unknown): boolean => validateGoogle({ body, binding: binding('google') });

const imagePart = { inlineData: { mimeType: 'image/png', data: 'abc' } };
const imageParts = (count: number): unknown[] =>
  Array.from({ length: count }, () => ({ inlineData: { mimeType: 'image/png', data: 'abc' } }));

describe('validateOpenAi', () => {
  it('accepts the chat baseline', () => {
    expect(openAi(openaiBody())).toBe(true);
  });

  it('accepts a function tool wrapper', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'search' } }))).toBe(true);
  });

  it('rejects a tool wrapper with an extra key', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'search' }, extra: 1 }))).toBe(false);
  });

  it('rejects a tool wrapper with a non-function type', () => {
    expect(openAi(openaiTool({ type: 'other', function: { name: 'search' } }))).toBe(false);
  });

  it('rejects a tool wrapper without a function', () => {
    expect(openAi(openaiTool({ type: 'function' }))).toBe(false);
  });

  it('rejects a tool wrapper with a null function', () => {
    expect(openAi(openaiTool({ type: 'function', function: null }))).toBe(false);
  });

  it('accepts a function name of length 1', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'a' } }))).toBe(true);
  });

  it('accepts a function name of length 256', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'a'.repeat(256) } }))).toBe(true);
  });

  it('rejects a function name of length 0', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: '' } }))).toBe(false);
  });

  it('rejects a nonstring function name', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 123 } }))).toBe(false);
  });

  it('rejects a function name of length 257', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'a'.repeat(257) } }))).toBe(false);
  });

  it('accepts an omitted strict flag', () => {
    expect(openAi(openaiBody({ tools: [
      { type: 'function', function: { name: 'search' } },
      { type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } },
    ] }))).toBe(true);
  });

  it('accepts strict true', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'search', strict: true } }))).toBe(true);
  });

  it('accepts strict false', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'search', strict: false } }))).toBe(true);
  });

  it('rejects a nonboolean strict flag', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'search', strict: 'yes' } }))).toBe(false);
  });

  it('accepts omitted parameters', () => {
    expect(openAi(openaiBody({ tools: [
      { type: 'function', function: { name: 'search' } },
      { type: 'function', function: { name: 'list', strict: true } },
    ] }))).toBe(true);
  });

  it('accepts object parameters', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'search', parameters: { type: 'object' } } }))).toBe(true);
  });

  it('rejects null parameters', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'search', parameters: null } }))).toBe(false);
  });

  it('rejects array parameters', () => {
    expect(openAi(openaiTool({ type: 'function', function: { name: 'search', parameters: [] } }))).toBe(false);
  });
});

describe('validateAnthropic', () => {
  it('accepts the messages baseline', () => {
    expect(anthropic(anthropicBody)).toBe(true);
  });

  it('accepts a tool without a type wrapper', () => {
    expect(anthropic(anthropicTool({ name: 'search', input_schema: { type: 'object' } }))).toBe(true);
  });

  it('rejects a tool with a type wrapper', () => {
    expect(anthropic(anthropicTool({ type: 'function', name: 'search', input_schema: {} }))).toBe(false);
  });

  it('accepts a tool with description and cache_control', () => {
    expect(anthropic(anthropicTool({ name: 'search', input_schema: {}, description: 'find', cache_control: { type: 'ephemeral' } }))).toBe(true);
  });

  it('accepts an omitted strict flag', () => {
    expect(anthropic(anthropicTool({ name: 'search', input_schema: {} }))).toBe(true);
  });

  it('accepts strict true', () => {
    expect(anthropic(anthropicTool({ name: 'search', input_schema: {}, strict: true }))).toBe(true);
  });

  it('accepts strict false', () => {
    expect(anthropic(anthropicTool({ name: 'search', input_schema: {}, strict: false }))).toBe(true);
  });

  it('rejects a nonboolean strict flag', () => {
    expect(anthropic(anthropicTool({ name: 'search', input_schema: {}, strict: 'yes' }))).toBe(false);
  });

  it('rejects an empty name', () => {
    expect(anthropic(anthropicTool({ name: '', input_schema: {} }))).toBe(false);
  });

  it('rejects a missing input_schema', () => {
    expect(anthropic(anthropicTool({ name: 'search' }))).toBe(false);
  });

  it('rejects a null input_schema', () => {
    expect(anthropic(anthropicTool({ name: 'search', input_schema: null }))).toBe(false);
  });

  it('rejects an array input_schema', () => {
    expect(anthropic(anthropicTool({ name: 'search', input_schema: [] }))).toBe(false);
  });

  it('rejects a tool with an unknown key', () => {
    expect(anthropic(anthropicTool({ name: 'search', input_schema: {}, extra: 1 }))).toBe(false);
  });
});

describe('validateGoogle', () => {
  it('accepts the contents baseline', () => {
    expect(google(googleBody)).toBe(true);
  });

  it('accepts function declarations', () => {
    expect(google(googleWith({ tools: [{ functionDeclarations: [{ name: 'search' }] }] }))).toBe(true);
  });

  it('rejects a malformed second function declaration', () => {
    expect(google(googleWith({ tools: [{ functionDeclarations: [{ name: 'search' }, { name: 'other', strict: 'no' }] }] }))).toBe(false);
  });

  it('accepts 100 function response image parts', () => {
    expect(google(googleResponse(imageParts(100)))).toBe(true);
  });

  it('rejects empty function response parts', () => {
    expect(google(googleResponse([]))).toBe(false);
  });

  it('rejects 101 function response parts', () => {
    expect(google(googleResponse(imageParts(101)))).toBe(false);
  });

  it('rejects a nonobject function response part', () => {
    expect(google(googleResponse(['image']))).toBe(false);
  });

  it('rejects a function response part with an extra key', () => {
    expect(google(googleResponse([{ ...imagePart, extra: 1 }]))).toBe(false);
  });

  it('rejects a function response part without inlineData', () => {
    expect(google(googleResponse([{}]))).toBe(false);
  });

  it('rejects a nonimage MIME type', () => {
    expect(google(googleResponse([{ inlineData: { mimeType: 'text/plain', data: 'abc' } }]))).toBe(false);
  });

  it('rejects nonstring inline data', () => {
    expect(google(googleResponse([{ inlineData: { mimeType: 'image/png', data: 123 } }]))).toBe(false);
  });

  it('rejects a later malformed function response part', () => {
    expect(google(googleResponse([imagePart, { inlineData: { mimeType: 'text/plain', data: 'abc' } }]))).toBe(false);
  });
});

describe('validateOpenAi messages and limits', () => {
  it('rejects an unsupported role', () => {
    expect(openAi(openaiBody({ messages: [{ role: 'critic', content: 'hi' }] }))).toBe(false);
  });

  it('rejects message audio', () => {
    expect(openAi(openaiBody({ messages: [{ role: 'user', content: 'hi', audio: {} }] }))).toBe(false);
  });

  it('accepts an assistant refusal part', () => {
    expect(openAi(openaiBody({ messages: [{ role: 'assistant', content: [{ type: 'refusal', refusal: 'no' }] }] }))).toBe(true);
  });

  it('accepts a user text and inline image part', () => {
    expect(openAi(openaiBody({ messages: [{ role: 'user', content: [
      { type: 'text', text: 'hi' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } },
    ] }] }))).toBe(true);
  });

  it('rejects a remote image url', () => {
    expect(openAi(openaiBody({ messages: [{ role: 'user', content: [
      { type: 'image_url', image_url: { url: 'https://example.test/x.png' } },
    ] }] }))).toBe(false);
  });

  it('rejects a nonstring image url', () => {
    expect(openAi(openaiBody({ messages: [{ role: 'user', content: [
      { type: 'image_url', image_url: { url: 123 } },
    ] }] }))).toBe(false);
  });

  it('accepts legacy max_tokens alone', () => {
    const { max_completion_tokens, ...legacy } = chatBody;
    expect(openAi({ ...legacy, max_tokens: max_completion_tokens })).toBe(true);
  });
});

describe('validateAnthropic messages and limits', () => {
  it('accepts user and assistant text blocks', () => {
    expect(anthropic({ ...anthropicBody, messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
    ] })).toBe(true);
  });

  it('rejects an unsupported role', () => {
    expect(anthropic({ ...anthropicBody, messages: [{ role: 'system', content: 'hi' }] })).toBe(false);
  });

  it('rejects empty content', () => {
    expect(anthropic({ ...anthropicBody, messages: [{ role: 'user', content: [] }] })).toBe(false);
  });

  it('rejects a nonstreaming request', () => {
    expect(anthropic({ ...anthropicBody, stream: false })).toBe(false);
  });

  it('rejects an unrecognized top-level field', () => {
    expect(anthropic({ ...anthropicBody, extra: 1 })).toBe(false);
  });

  it('rejects max_tokens above the grant', () => {
    expect(anthropic({ ...anthropicBody, max_tokens: binding('anthropic').maxOutputTokens + 1 })).toBe(false);
  });
});

describe('validateGoogle tools and config', () => {
  it('rejects two tool groups', () => {
    expect(google(googleWith({ tools: [
      { functionDeclarations: [{ name: 'a' }] },
      { functionDeclarations: [{ name: 'b' }] },
    ] }))).toBe(false);
  });

  it('rejects a tool group with an extra key', () => {
    expect(google(googleWith({ tools: [{ functionDeclarations: [{ name: 'search' }], extra: 1 }] }))).toBe(false);
  });

  it('rejects empty function declarations', () => {
    expect(google(googleWith({ tools: [{ functionDeclarations: [] }] }))).toBe(false);
  });

  it('rejects a missing generationConfig', () => {
    expect(google({ contents: googleBody.contents })).toBe(false);
  });

  it('rejects zero maxOutputTokens', () => {
    expect(google(googleWith({ generationConfig: { maxOutputTokens: 0 } }))).toBe(false);
  });

  it('accepts candidateCount 1', () => {
    expect(google(googleWith({ generationConfig: { maxOutputTokens: 30, candidateCount: 1 } }))).toBe(true);
  });

  it('rejects candidateCount 2', () => {
    expect(google(googleWith({ generationConfig: { maxOutputTokens: 30, candidateCount: 2 } }))).toBe(false);
  });

  it('rejects an unexpected top-level key', () => {
    expect(google(googleWith({ extra: 1 }))).toBe(false);
  });

  it('accepts a systemInstruction text part', () => {
    expect(google(googleWith({ systemInstruction: { parts: [{ text: 'sys' }] } }))).toBe(true);
  });

  it('rejects a null systemInstruction', () => {
    expect(google(googleWith({ systemInstruction: null }))).toBe(false);
  });

  it('rejects an empty-parts systemInstruction', () => {
    expect(google(googleWith({ systemInstruction: { parts: [] } }))).toBe(false);
  });

  it('rejects a nonimage direct inlineData', () => {
    expect(google(googleWith({ contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'text/plain', data: 'abc' } }] }] }))).toBe(false);
  });
});

describe('binding-free route parsing', () => {
  it('presents a valid model and limit without granting either', () => {
    const body = { ...anthropicBody, model: 'other-model', max_tokens: Number.MAX_SAFE_INTEGER };
    expect(parseModelBrokerRequest({ protocol: 'anthropic', body })).toEqual({
      protocol: 'anthropic', body, model: 'other-model', maxOutputTokens: Number.MAX_SAFE_INTEGER,
    });
    expect(anthropic(body)).toBe(false);
    expect(anthropic({ ...body, model: anthropicBody.model })).toBe(false);
    expect(anthropic({ ...anthropicBody, model: 'other-model' })).toBe(false);
  });

  it('parses the Google output limit without inventing a body model', () => {
    expect(parseModelBrokerRequest({ protocol: 'google', body: googleBody })).toEqual({
      protocol: 'google', body: googleBody, maxOutputTokens: 30,
    });
  });

  it('refuses ambiguous OpenAI token limit aliases at the route boundary', () => {
    expect(parseModelBrokerRequest({
      protocol: 'openai', body: { ...chatBody, max_tokens: 1, max_completion_tokens: 1 },
    })).toBeUndefined();
  });
});
