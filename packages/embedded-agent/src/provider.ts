import { InMemoryCredentialStore, lazyStream, normalizeContext, type Model } from '@earendil-works/pi-ai';
import {
  anthropicMessagesApi, googleGenerativeAIApi, openAICompletionsApi, openAIResponsesApi,
} from '@earendil-works/pi-ai/compat';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createStreamingRedactor } from '@jini-ai/core/redaction';
import type { EmbeddedAgentOptions } from './contracts.js';
import { scrubProviderEvents } from './stream-redaction.js';

const providers = {
  openai: { api: 'openai-responses', baseUrl: 'https://api.openai.com/v1', header: 'authorization' },
  anthropic: { api: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', header: 'x-api-key' },
  google: { api: 'google-generative-ai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', header: 'x-goog-api-key' },
  openrouter: { api: 'openai-completions', baseUrl: 'https://openrouter.ai/api/v1', header: 'authorization' },
  'openai-compatible': { api: 'openai-completions', baseUrl: '', header: 'authorization' },
} as const;

const apis = {
  'openai-responses': openAIResponsesApi,
  'openai-completions': openAICompletionsApi,
  'anthropic-messages': anthropicMessagesApi,
  'google-generative-ai': googleGenerativeAIApi,
};

const placeholder = 'embedded-provider-credential';

export function redact(text: string, key: string): string {
  return text.replaceAll(key, '[redacted]');
}

function scrubStream(body: ReadableStream<Uint8Array>, key: string) {
  const escaped = JSON.stringify(key).slice(1, -1);
  const scrubber = createStreamingRedactor({
    policy: 'exact-only', exactSecrets: [key, escaped], maxHold: Math.max(key.length, escaped.length) + 2,
  });
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(encoder.encode(scrubber.push(decoder.decode(chunk, { stream: true }))));
    },
    flush(controller) {
      controller.enqueue(encoder.encode(scrubber.push(decoder.decode()) + scrubber.flush()));
    },
  }));
}

function safeResponse(response: Response, key: string): Response {
  const headers = new Headers();
  for (const [name, value] of response.headers) {
    if (!name.includes(key)) headers.set(name, redact(value, key));
  }
  // Fetch has already decoded the wire body. The scrubbed byte length can also change.
  headers.delete('content-encoding');
  headers.delete('content-length');
  const body = response.body && scrubStream(response.body, key);
  return new Response(body, { status: response.status, statusText: redact(response.statusText, key), headers });
}

function providerFetch(endpoint: URL, header: string, key: string): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const target = new URL(request.url);
    if (target.origin !== endpoint.origin) throw new Error('Provider request did not match the configured endpoint.');
    const headers = new Headers(request.headers);
    for (const name of ['authorization', 'x-api-key', 'x-goog-api-key']) headers.delete(name);
    try { headers.set(header, header === 'authorization' ? `Bearer ${key}` : key); }
    catch { throw new Error('The API key is not a valid HTTP credential.'); }
    // The real credential is added after Pi and its extensions have prepared the HTTP request.
    // The response is scrubbed before provider SDK diagnostics or Pi callbacks can inspect it.
    const response = await fetch(request, { headers, redirect: 'error' });
    return safeResponse(response, key);
  };
}

export function selectProvider(options: EmbeddedAgentOptions) {
  const spec = providers[options.provider];
  if (!spec || !options.model.trim() || !options.apiKey.trim()) {
    throw new Error('A supported provider, model, and API key are required.');
  }
  const baseUrl = (options.baseUrl ?? spec.baseUrl).replace(/\/+$/u, '');
  const endpoint = URL.parse(baseUrl);
  if (!endpoint || !['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new Error('The provider requires an HTTP or HTTPS base URL.');
  }
  const api = options.provider === 'openai' && baseUrl !== spec.baseUrl ? 'openai-completions' : spec.api;
  return { api, baseUrl, fetch: providerFetch(endpoint, spec.header, options.apiKey) };
}

export async function createProviderRuntime(options: EmbeddedAgentOptions, selected: ReturnType<typeof selectProvider>) {
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
  const provider = options.provider === 'openai-compatible' ? 'openai' : options.provider;
  const known = runtime.getModel(provider, options.model);
  const model: Model<typeof selected.api> = {
    id: options.model, name: known?.name ?? options.model, provider, api: selected.api, baseUrl: selected.baseUrl,
    input: known?.input ?? ['text'], cost: known?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: known?.api === selected.api && known.reasoning,
    contextWindow: known?.contextWindow ?? 128_000, maxTokens: known?.maxTokens ?? 16_384,
  };
  await runtime.setRuntimeApiKey(provider, placeholder);
  const api = apis[selected.api]();
  // Some Pi providers are hard-wired to a particular API. Select the protocol explicitly
  // and keep the session's extensions from replacing the configured model or provider URL.
  runtime.streamSimple = (_model, context, request) => lazyStream(model, async () => {
    const { transformHeaders, ...rest } = request ?? {};
    const headers = await transformHeaders?.(rest.headers ?? {}) ?? rest.headers;
    const stream = api.streamSimple(model, normalizeContext(context), {
      ...rest, ...(headers ? { headers } : {}), fetch: selected.fetch, apiKey: placeholder, transport: 'sse',
    });
    return scrubProviderEvents(stream, options.apiKey);
  }, undefined, request?.signal);
  return { runtime, model };
}
