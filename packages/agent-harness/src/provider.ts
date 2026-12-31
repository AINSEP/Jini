import { checkEffort, type EffortOptions } from './effort.js';
import { getCurrentTools, InMemoryCredentialStore, lazyStream, normalizeContext, type Model } from '@earendil-works/pi-ai';
import {
  anthropicMessagesApi, googleGenerativeAIApi, openAICompletionsApi, openAIResponsesApi,
} from '@earendil-works/pi-ai/compat';
import type { ModelThinkingLevel as ThinkingLevel } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { safeResponse } from './transport.js';
import type { AgentHarnessOptions, AgentHarnessModelCost } from './contracts.js';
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

const placeholder = 'agent-harness-provider-credential';

function providerFetch(endpoint: URL, header: string, key: string, send: typeof fetch = globalThis.fetch): typeof fetch {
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
    const response = await send(request, { headers, redirect: 'error' });
    return safeResponse(response, key);
  };
}

function providerEndpoint(baseUrl: string): URL {
  const endpoint = URL.parse(baseUrl);
  if (!endpoint || !['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new Error('The provider requires an HTTP or HTTPS base URL.');
  }
  return endpoint;
}

export function selectProvider(options: AgentHarnessOptions) {
  const spec = providers[options.provider];
  if (!spec || !options.model.trim() || !options.apiKey.trim()) {
    throw new Error('A supported provider, model, and API key are required.');
  }
  const baseUrl = (options.baseUrl ?? spec.baseUrl).replace(/(?<!\/)\/+$/u, '');
  const endpoint = providerEndpoint(baseUrl);
  const api = options.provider === 'openai' && baseUrl !== spec.baseUrl ? 'openai-completions' : spec.api;
  return { api, baseUrl, fetch: providerFetch(endpoint, spec.header, options.apiKey) };
}

type SelectedProvider = ReturnType<typeof selectProvider>;

function imageInputs({ imageInput: declared }: AgentHarnessOptions, known: Model<SelectedProvider['api']>['input']): Model<SelectedProvider['api']>['input'] {
  if (declared === undefined) return known;
  return declared ? ['text', 'image'] : ['text'];
}

function catalogModel(runtime: ModelRuntime, options: AgentHarnessOptions) {
  const provider = options.provider === 'openai-compatible' ? 'openai' : options.provider;
  return { provider, known: runtime.getModel(provider, options.model) };
}

function selectedModel(runtime: ModelRuntime, options: AgentHarnessOptions, selected: SelectedProvider): Model<SelectedProvider['api']> {
  const { provider, known } = catalogModel(runtime, options);
  const metadata = known ?? {
    name: options.model, input: ['text' as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false, api: selected.api, contextWindow: 128_000, maxTokens: 16_384,
  };
  const { name, cost, contextWindow, maxTokens } = metadata;
  const input = imageInputs(options, metadata.input);
  return withEffort({
    id: options.model, name, provider, api: selected.api, baseUrl: selected.baseUrl,
    input, cost, contextWindow, maxTokens, reasoning: metadata.api === selected.api && metadata.reasoning,
    ...(metadata.api === selected.api && known?.thinkingLevelMap ? { thinkingLevelMap: known.thinkingLevelMap } : {}),
  }, options.reasoningEffort);
}

/** Pi's name for an effort value. */
export const thinkingLevel = (effort: string) => (effort === 'none' ? 'off' : effort) as ThinkingLevel;

/** A chosen effort is sent even for a model the catalog does not know to reason. */
function withEffort(model: Model<SelectedProvider['api']>, effort: string | undefined): Model<SelectedProvider['api']> {
  if (!effort) return model;
  const level = thinkingLevel(effort);
  return { ...model, reasoning: true, thinkingLevelMap: { ...model.thinkingLevelMap, [level]: model.thinkingLevelMap?.[level] ?? effort } };
}

/** Why the next step must not be requested, if it must not. */
type StepGate = () => string | undefined;

function sessionStream(model: Model<SelectedProvider['api']>, selected: SelectedProvider, apiKey: string, gate: StepGate): ModelRuntime['streamSimple'] {
  const api = apis[selected.api]();
  // Some Pi providers are hard-wired to a particular API. Select the protocol explicitly
  // and keep the session's extensions from replacing the configured model or provider URL.
  return (_model, context, request) => lazyStream(model, async () => {
    // Summaries and titles carry no tools and are not steps of the turn.
    const prepared = normalizeContext(context);
    // Summaries and titles carry no tools and are not steps of the turn.
    const refusal = getCurrentTools(prepared.messages).length ? gate() : undefined;
    if (refusal) throw new Error(refusal);
    const { transformHeaders, ...rest } = request ?? {};
    const headers = await transformHeaders?.(rest.headers ?? {}) ?? rest.headers;
    const stream = api.streamSimple(model, prepared, {
      ...rest, ...(headers ? { headers } : {}), fetch: selected.fetch, apiKey: placeholder, transport: 'sse',
    });
    return scrubProviderEvents(stream, apiKey);
  }, undefined, request?.signal);
}

export async function createProviderRuntime(options: EffortOptions, selected: SelectedProvider, gate: StepGate, signal: AbortSignal) {
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
  try {
    await checkEffort(options, signal, { knownReasoning: options.provider === 'openai-compatible' ? undefined : catalogModel(runtime, options).known?.reasoning });
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
  const model = selectedModel(runtime, options, selected);
  await runtime.setRuntimeApiKey(model.provider, placeholder);
  runtime.streamSimple = sessionStream(model, selected, options.apiKey, gate);
  const price: AgentHarnessModelCost | undefined = options.modelCost ?? catalogModel(runtime, options).known?.cost;
  return { runtime, model, price };
}
