import type { ModelBinding, ModelBrokerPorts, ModelLedgerRow } from '../model-broker.js';
import type { BrokerRequest, BrokerTransport } from '../model-broker-types.js';

export const secret = 'server-secret-split-key';
const encoder = new TextEncoder();
export const utf8 = (text: string): Uint8Array => encoder.encode(text);
export const event = (data: object | '[DONE]', name?: string): string =>
  (name ? `event: ${name}\n` : '') + `data: ${data === '[DONE]' ? data : JSON.stringify(data)}\n\n`;

export const chatBody = {
  model: 'bound-model', stream: true, max_completion_tokens: 30, stream_options: { include_usage: true },
  messages: [{ role: 'user', content: 'hi' }],
};
export const chatFinish = event({ choices: [{ index: 0, finish_reason: 'tool_calls', delta: {} }] });
export const chatDone = event('[DONE]');
export const chatUsage = event({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3 } });
export const chatTool = event({ choices: [{ index: 0, delta: {
  tool_calls: [{ index: 0, id: 'call-1', function: { name: 'search', arguments: '{"q":"雪"}' } }],
} }] });

export function nativeResponse(body: AsyncIterable<Uint8Array> | null, status = 200, contentType = 'text/event-stream; charset=utf-8'): Awaited<ReturnType<BrokerTransport>> {
  return { ok: status === 200, status, body, contentType };
}

export async function* splitBytes(text: string): AsyncGenerator<Uint8Array> {
  for (const byte of utf8(text)) yield Uint8Array.of(byte);
}

export function fixture(options: {
  binding?: Partial<ModelBinding>;
  upstream?: BrokerTransport;
} = {}) {
  const rows: ModelLedgerRow[] = [];
  const order: string[] = [];
  const sent: Parameters<BrokerTransport>[0][] = [];
  const binding = {
    grantId: 'grant-1', scope: 'host/tenant/1', providerId: 'provider-1', protocol: 'openai', model: 'bound-model',
    origin: 'https://models.example.test', maxOutputTokens: 64, expiresAt: 1_000_000,
    pricing: { inputUsdPerMTok: '2', outputUsdPerMTok: '3', cachedInputUsdPerMTok: '0.5',
      cacheWriteUsdPerMTok: { '5m': '3', '1h': '4' } },
    ...options.binding,
  } satisfies ModelBinding;
  const ports: ModelBrokerPorts = {
    authorize: async () => binding,
    resolveKey: async () => secret,
    ledger: { append: async ({ row }) => { rows.push(row); order.push(row.kind); return 'appended'; } },
  };
  const transport: BrokerTransport = async (input) => {
    sent.push(input);
    order.push('send');
    return options.upstream?.(input) ?? nativeResponse(splitBytes(chatTool + chatFinish + chatUsage + chatDone));
  };
  const limits = {
    now: (): number => 0, newRequestId: (): string => 'server-id',
    lookup: async () => [{ address: '8.8.8.8', family: 4 }],
    transport,
  };
  return { rows, order, sent, binding, ports, limits };
}

export function call(body: unknown = chatBody, options: { suffix?: string; providerId?: string; signal?: AbortSignal; query?: string } = {}): BrokerRequest {
  const suffix = options.suffix ?? '/chat/completions';
  return {
    route: { providerId: options.providerId ?? 'provider-1', suffix },
    request: new Request(`https://host.example.test/api/models/provider-1${suffix}${options.query ?? ''}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer host-grant',
        'x-api-key': 'caller-key', 'x-extra': 'do-not-send' },
      body: JSON.stringify(body), ...(options.signal ? { signal: options.signal } : {}),
    }),
  };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

export function stalled(): { source: AsyncIterable<Uint8Array>; cancelled: ReturnType<typeof deferred<void>> } {
  const cancelled = deferred<void>();
  const source: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<Uint8Array>>(() => {}),
      return: async () => { cancelled.resolve(); return { done: true, value: undefined }; },
    }),
  };
  return { source, cancelled };
}
