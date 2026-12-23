import { providerToolLoopExitReason } from '../tool-loop-verdict.js';
import { buildOpenAiAssistantToolCalls, executeOpenAiToolCalls, buildOpenAiToolExchangeMessages } from '../openai-chat-tool-results.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  runAzureToolTurn,
  type AzureContentPart,
  type AzureMessageParam,
  type AzureToolCall,
  type AzureTurnEvent,
} from '../azure-chat.js';
import { pinnedFetch } from '../connection-guard.js';

// Replace DNS I/O, keeping the fail-closed guard real and rejecting unknown fixture hosts.
vi.mock('node:dns', () => ({
  promises: {
    lookup: async (hostname: string) => {
      if (hostname !== 'my-resource.openai.azure.com') throw new Error(`ENOTFOUND ${hostname}`);
      return [{ address: '8.8.8.8', family: 4 }];
    },
  },
}));

/**
 * `pinnedFetch` (the transport `runOpenAiCompatibleRequest` actually calls on Azure's behalf,
 * since the DNS-rebinding fix — see `connection-guard.ts`) is mocked instead of global `fetch`: it
 * dials via `node:https`/`node:http`, not `fetch`, so stubbing `globalThis.fetch` no longer
 * intercepts anything. Every other export stays real — only the actual network call is replaced.
 */
vi.mock('../connection-guard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../connection-guard.js')>();
  return { ...actual, pinnedFetch: vi.fn() };
});

function sseBody(...lines: string[]): AsyncIterable<string> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const line of lines) yield line;
    },
  };
}

function chunk(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function done(): string {
  return 'data: [DONE]\n\n';
}

function textChunk(content: string): string {
  return chunk({ id: 'c1', choices: [{ index: 0, delta: { content }, finish_reason: null }] });
}

function toolCallStartChunk(index: number, id: string, name: string): string {
  return chunk({
    id: 'c1',
    choices: [{ index: 0, delta: { tool_calls: [{ index, id, type: 'function', function: { name, arguments: '' } }] }, finish_reason: null }],
  });
}

function toolCallArgsChunk(index: number, argsFragment: string): string {
  return chunk({
    id: 'c1',
    choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: argsFragment } }] }, finish_reason: null }],
  });
}

function finishChunk(reason: string): string {
  return chunk({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: reason }] });
}

function usageChunk(usage: Record<string, unknown>): string {
  return chunk({ id: 'c1', choices: [], usage });
}

function okResponse(body: AsyncIterable<string>) {
  return { ok: true, status: 200, body, text: async () => '' };
}

const baseMessages: AzureMessageParam[] = [{ role: 'user', content: 'hi' }];

describe('runAzureToolTurn', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(pinnedFetch).mockReset();
  });

  it('rejects a forbidden internal base url without making any request', async () => {
    const fetchMock = vi.fn();
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);
    const events: AzureTurnEvent[] = [];
    const result = await runAzureToolTurn({ apiKey: 'azure-key', baseUrl: 'http://10.0.0.5', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events.filter((e) => e.type === 'end')).toEqual([{ type: 'end', reason: 'error' }]);
    expect(result.finishReason).toBeNull();
  });

  it('reports a network error redacted', async () => {
    vi.mocked(pinnedFetch).mockImplementation(vi.fn().mockRejectedValue(new Error('ECONNRESET')));
    const events: AzureTurnEvent[] = [];
    await runAzureToolTurn({ apiKey: 'azure-secret', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) });
    expect(events).toEqual([
      { type: 'error', message: 'ECONNRESET' },
      { type: 'end', reason: 'error' },
    ]);
  });

  it('reports a non-ok JSON error response with status code, redacting the api key', async () => {
    vi.mocked(pinnedFetch).mockImplementation(vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        body: null,
        text: async () => JSON.stringify({ error: { message: 'Access denied due to invalid subscription key: azure-secret' } }),
      }),
    );
    const events: AzureTurnEvent[] = [];
    await runAzureToolTurn({ apiKey: 'azure-secret', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) });
    expect(events).toEqual([
      { type: 'error', message: 'Access denied due to invalid subscription key: [REDACTED:exact_secret]', code: '401' },
      { type: 'end', reason: 'error' },
    ]);
  });

  it('reports a missing response body as an error, using the Azure OpenAI provider label', async () => {
    vi.mocked(pinnedFetch).mockImplementation(vi.fn().mockResolvedValue({ ok: true, status: 200, body: null, text: async () => '' }));
    const events: AzureTurnEvent[] = [];
    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) });
    expect(events).toEqual([
      { type: 'error', message: 'Azure OpenAI response had no body' },
      { type: 'end', reason: 'error' },
    ]);
  });

  it('builds the deployment URL with api-version, uses the api-key header (not Authorization), and streams text_delta/usage through to a stop end', async () => {
    const body = sseBody(textChunk('Hello'), usageChunk({ total_tokens: 12 }), finishChunk('stop'), done());
    const fetchMock = vi.fn().mockResolvedValue(okResponse(body));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);
    const events: AzureTurnEvent[] = [];
    const result = await runAzureToolTurn({ apiKey: 'azure-key', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) });
    expect(events).toEqual([
      { type: 'status', label: 'requesting' },
      { type: 'text_delta', delta: 'Hello' },
      { type: 'usage', usage: { total_tokens: 12 } },
      { type: 'end', reason: 'stop' },
    ]);
    expect(result).toEqual({ finishReason: 'stop', toolTurns: 0 });
    const [{ url, init }] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://my-resource.openai.azure.com/openai/deployments/gpt-4o-deployment/chat/completions?api-version=2024-10-21');
    expect(init.headers['api-key']).toBe('azure-key');
    expect(init.headers.authorization).toBeUndefined();
    expect(init.headers['HTTP-Referer']).toBeUndefined();
  });

  it('uses a caller-supplied apiVersion instead of the default, and merges extraHeaders with no hardcoded product-identity header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(sseBody(finishChunk('stop'), done())));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);
    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com/', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: () => {} }, { apiVersion: '2099-01-01', extraHeaders: { 'X-Caller-App': 'my-app' } });
    const [{ url, init }] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://my-resource.openai.azure.com/openai/deployments/gpt-4o-deployment/chat/completions?api-version=2099-01-01');
    expect(init.headers['X-Caller-App']).toBe('my-app');
    expect(Object.keys(init.headers)).not.toContain('X-Title');
  });

  it('always sends max_tokens (never max_completion_tokens, regardless of deployment name), defaulting to 8192 — matches a live comparison against OD\'s real azure handler', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(sseBody(finishChunk('stop'), done())));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);

    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: () => {} });
    expect(JSON.parse(fetchMock.mock.calls[0]![0].init.body)).toMatchObject({ max_tokens: 8192 });

    fetchMock.mockClear();
    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: () => {} }, { maxTokens: 1024 });
    expect(JSON.parse(fetchMock.mock.calls[0]![0].init.body)).toMatchObject({ max_tokens: 1024 });

    // Even a deployment named after a newer model family still gets the legacy field first — Azure
    // deployment names are caller-defined strings, not necessarily matching OpenAI's own scheme.
    fetchMock.mockClear();
    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'my-gpt-5-deployment', messages: baseMessages, onEvent: () => {} });
    const body = JSON.parse(fetchMock.mock.calls[0]![0].init.body);
    expect(body.max_tokens).toBe(8192);
    expect(body.max_completion_tokens).toBeUndefined();
  });

  it('forwards an explicit temperature and omits the field entirely when the caller sets none', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(sseBody(finishChunk('stop'), done())));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);

    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'd', messages: baseMessages, onEvent: () => {} }, { temperature: 0.2 });
    expect(JSON.parse(fetchMock.mock.calls[0]![0].init.body).temperature).toBe(0.2);

    // Omitted rather than sent as null/undefined: some deployments reject an explicit null, and a
    // reasoning deployment rejects the parameter outright.
    fetchMock.mockClear();
    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'd', messages: baseMessages, onEvent: () => {} });
    expect(JSON.parse(fetchMock.mock.calls[0]![0].init.body)).not.toHaveProperty('temperature');
  });

  it('sends temperature 0 rather than treating it as absent', async () => {
    // `0` is the most useful value a caller can pick and the easiest to lose to a truthiness check.
    const fetchMock = vi.fn().mockResolvedValue(okResponse(sseBody(finishChunk('stop'), done())));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);
    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'd', messages: baseMessages, onEvent: () => {} }, { temperature: 0 });
    expect(JSON.parse(fetchMock.mock.calls[0]![0].init.body).temperature).toBe(0);
  });

  it('forwards a non-empty tools array verbatim, and omits the field for an empty one', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(sseBody(finishChunk('stop'), done())));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);
    const tools = [{ type: 'function' as const, function: { name: 'get_weather', description: 'w', parameters: { type: 'object' } } }];
    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'd', messages: baseMessages, onEvent: () => {} }, { tools });
    expect(JSON.parse(fetchMock.mock.calls[0]![0].init.body).tools).toEqual(tools);

    // Azure rejects `tools: []` with a 400, so an empty list must be indistinguishable from no list.
    fetchMock.mockClear();
    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'd', messages: baseMessages, onEvent: () => {} }, { tools: [] });
    expect(JSON.parse(fetchMock.mock.calls[0]![0].init.body)).not.toHaveProperty('tools');
  });

  it('passes a caller AbortSignal through to fetch so a cancelled turn actually cancels the request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(sseBody(finishChunk('stop'), done())));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);
    const controller = new AbortController();
    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'd', messages: baseMessages, onEvent: () => {} }, { signal: controller.signal });
    expect(fetchMock.mock.calls[0]![0].init.signal).toBe(controller.signal);
  });

  it('retries once with max_completion_tokens when the deployment rejects the legacy max_tokens field with a 400 — matches OD\'s real [proxy:azure] retry', async () => {
    const unsupportedParamError = 'Unsupported parameter: \'max_tokens\' is not supported with this model. Use \'max_completion_tokens\' instead.';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 400, body: null, text: async () => unsupportedParamError })
      .mockResolvedValueOnce(okResponse(sseBody(textChunk('ok'), finishChunk('stop'), done())));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);

    const events: AzureTurnEvent[] = [];
    const result = await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'my-gpt-5-deployment', messages: baseMessages, onEvent: (e) => events.push(e) });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(fetchMock.mock.calls[0]![0].init.body);
    expect(firstBody.max_tokens).toBe(8192);
    expect(firstBody.max_completion_tokens).toBeUndefined();
    const secondBody = JSON.parse(fetchMock.mock.calls[1]![0].init.body);
    expect(secondBody.max_completion_tokens).toBe(8192);
    expect(secondBody.max_tokens).toBeUndefined();
    // The retry reuses the same URL/headers — only the body's token-limit field changes.
    expect(fetchMock.mock.calls[1]![0].url).toBe(fetchMock.mock.calls[0]![0].url);
    expect(fetchMock.mock.calls[1]![0].init.headers).toEqual(fetchMock.mock.calls[0]![0].init.headers);

    expect(result).toEqual({ finishReason: 'stop', toolTurns: 0 });
    expect(events).toEqual([
      { type: 'status', label: 'requesting' },
      { type: 'text_delta', delta: 'ok' },
      { type: 'end', reason: 'stop' },
    ]);
  });

  it('does not retry a second time — a 400 on the retried request surfaces as a normal error', async () => {
    const unsupportedParamError = 'Unsupported parameter: \'max_tokens\' is not supported with this model. Use \'max_completion_tokens\' instead.';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 400, body: null, text: async () => unsupportedParamError })
      .mockResolvedValueOnce({ ok: false, status: 400, body: null, text: async () => unsupportedParamError });
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);

    const events: AzureTurnEvent[] = [];
    await runAzureToolTurn({ apiKey: 'azure-retry-key', baseUrl: 'https://my-resource.openai.azure.com', model: 'my-gpt-5-deployment', messages: baseMessages, onEvent: (e) => events.push(e) });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(events).toEqual([
      { type: 'error', message: unsupportedParamError, messageIsOutput: true, code: '400' },
      { type: 'end', reason: 'error' },
    ]);
  });

  it('does not retry on a 400 unrelated to the token-limit field', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 400, body: null, text: async () => JSON.stringify({ error: { message: 'Invalid request' } }) });
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);

    const events: AzureTurnEvent[] = [];
    await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      { type: 'error', message: 'Invalid request', code: '400' },
      { type: 'end', reason: 'error' },
    ]);
  });

  it('runs a full tool-call loop: accumulates streamed argument fragments, invokes executeTool, and continues to a final stop', async () => {
    const firstBody = sseBody(
      textChunk("Let's check "),
      toolCallStartChunk(0, 'call_1', 'get_weather'),
      toolCallArgsChunk(0, '{"location":"SF"}'),
      finishChunk('tool_calls'),
      done(),
    );
    const secondBody = sseBody(textChunk('Sunny.'), finishChunk('stop'), done());
    const fetchMock = vi.fn().mockResolvedValueOnce(okResponse(firstBody)).mockResolvedValueOnce(okResponse(secondBody));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);
    const executeTool = vi.fn().mockResolvedValue({ content: '72F sunny' });
    const events: AzureTurnEvent[] = [];
    const result = await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) }, { executeTool });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(executeTool).toHaveBeenCalledWith({ id: 'call_1', name: 'get_weather', input: { location: 'SF' } });
    expect(result).toEqual({ finishReason: 'stop', toolTurns: 1 });
    expect(events.filter((e) => e.type === 'end')).toEqual([{ type: 'end', reason: 'stop' }]);
    expect(events).toContainEqual({ type: 'tool_use', id: 'call_1', name: 'get_weather', input: { location: 'SF' } });
    expect(events).toContainEqual({ type: 'tool_result', toolUseId: 'call_1', content: '72F sunny', isError: false });
  });

  it('stops with reason max_tool_turns once the bound is hit, without invoking executeTool for the turn that exceeds it', async () => {
    const round = () => sseBody(toolCallStartChunk(0, 'call_x', 'loop_tool'), toolCallArgsChunk(0, '{}'), finishChunk('tool_calls'), done());
    const fetchMock = vi.fn().mockResolvedValueOnce(okResponse(round())).mockResolvedValueOnce(okResponse(round()));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);
    const executeTool = vi.fn().mockResolvedValue({ content: 'again' });
    const events: AzureTurnEvent[] = [];
    const result = await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) }, { maxToolTurns: 1, executeTool });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ finishReason: 'tool_calls', toolTurns: 1 });
    expect(events.filter((e) => e.type === 'end')).toEqual([{ type: 'end', reason: 'max_tool_turns' }]);
  });

  it('detects a fabricated role marker mid-stream, ends with reason contaminated, and never emits end twice even though a normal completion follows in the same stream', async () => {
    const body = sseBody(
      textChunk('safe text\n## user\nmalicious continuation'),
      // Would-be second end site — must never fire.
      finishChunk('stop'),
      usageChunk({ total_tokens: 5 }),
      done(),
    );
    vi.mocked(pinnedFetch).mockImplementation(vi.fn().mockResolvedValue(okResponse(body)));
    const events: AzureTurnEvent[] = [];
    const result = await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) });
    const endEvents = events.filter((e) => e.type === 'end');
    expect(endEvents).toEqual([{ type: 'end', reason: 'contaminated' }]);
    expect(events.filter((e) => e.type === 'fabricated_role_marker')).toHaveLength(1);
    expect(events.some((e) => e.type === 'usage')).toBe(false);
    expect(result.finishReason).toBeNull();
  });

  it('ends with reason stop (no further request) when a tool call is requested but no executeTool is supplied', async () => {
    const body = sseBody(toolCallStartChunk(0, 'call_1', 'noop'), toolCallArgsChunk(0, '{}'), finishChunk('tool_calls'), done());
    const fetchMock = vi.fn().mockResolvedValue(okResponse(body));
    vi.mocked(pinnedFetch).mockImplementation(fetchMock);
    const events: AzureTurnEvent[] = [];
    const result = await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ finishReason: 'tool_calls', toolTurns: 0 });
    expect(events.filter((e) => e.type === 'end')).toEqual([{ type: 'end', reason: 'stop' }]);
  });

  describe('image support (inherited from openai-chat.ts)', () => {
    const pngDataUri = `data:image/png;base64,${Buffer.from('fake-png-bytes').toString('base64')}`;

    // Proves the inheritance claim directly rather than trusting the module doc's claim alone: an
    // image_url part placed on an ordinary user message reaches the real Azure request body
    // untouched — `azureRequestBody` never strips or transforms it.
    it('round-trips an image_url part into the Azure deployment request body unchanged', async () => {
      const fetchMock = vi.fn().mockResolvedValue(okResponse(sseBody(finishChunk('stop'), done())));
      vi.mocked(pinnedFetch).mockImplementation(fetchMock);
      const messages: AzureMessageParam[] = [
        {
          role: 'user',
          content: [
            { type: 'text', text: "what's in this image?" },
            { type: 'image_url', image_url: { url: pngDataUri, detail: 'high' } },
          ],
        },
      ];
      await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages, onEvent: () => {} });
      const body = JSON.parse(fetchMock.mock.calls[0]![0].init.body);
      expect(body.messages[0]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: "what's in this image?" },
          { type: 'image_url', image_url: { url: pngDataUri, detail: 'high' } },
        ],
      });
    });

    it('still sends a plain string message content unchanged (backward compatibility)', async () => {
      const fetchMock = vi.fn().mockResolvedValue(okResponse(sseBody(finishChunk('stop'), done())));
      vi.mocked(pinnedFetch).mockImplementation(fetchMock);
      await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: () => {} });
      const body = JSON.parse(fetchMock.mock.calls[0]![0].init.body);
      expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    });

    it('keeps a tool result with a screenshot text-only on the tool message and delivers the image via a synthetic follow-up user message', async () => {
      const firstBody = sseBody(toolCallStartChunk(0, 'call_1', 'screenshot'), toolCallArgsChunk(0, '{}'), finishChunk('tool_calls'), done());
      const secondBody = sseBody(textChunk('looks good'), finishChunk('stop'), done());
      const fetchMock = vi.fn().mockResolvedValueOnce(okResponse(firstBody)).mockResolvedValueOnce(okResponse(secondBody));
      vi.mocked(pinnedFetch).mockImplementation(fetchMock);
      const executeTool = vi.fn().mockResolvedValue({
        content: [
          { type: 'text', text: 'here is the current render' },
          { type: 'image_url', image_url: { url: pngDataUri } },
        ],
      });
      const events: AzureTurnEvent[] = [];
      await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) }, { executeTool });

      const secondCallBody = JSON.parse(fetchMock.mock.calls[1]![0].init.body);
      expect(secondCallBody.messages).toHaveLength(4);
      expect(secondCallBody.messages[2]).toEqual({
        role: 'tool',
        content: [{ type: 'text', text: 'here is the current render' }],
        tool_call_id: 'call_1',
      });
      expect(secondCallBody.messages[3]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: 'Image output from tool `screenshot` (tool_call_id: call_1):' },
          { type: 'image_url', image_url: { url: pngDataUri } },
        ],
      });
      expect(events).toContainEqual({
        type: 'tool_result',
        toolUseId: 'call_1',
        content: [
          { type: 'text', text: 'here is the current render' },
          { type: 'image_url', image_url: { url: pngDataUri } },
        ],
        isError: false,
      });
    });

    it('rejects an unsupported image media type as an isError tool_result instead of forwarding it', async () => {
      const body = sseBody(toolCallStartChunk(0, 'call_1', 'screenshot'), toolCallArgsChunk(0, '{}'), finishChunk('tool_calls'), done());
      const fetchMock = vi.fn().mockResolvedValueOnce(okResponse(body)).mockResolvedValueOnce(okResponse(sseBody(finishChunk('stop'), done())));
      vi.mocked(pinnedFetch).mockImplementation(fetchMock);
      const executeTool = vi.fn().mockResolvedValue({ content: [{ type: 'image_url', image_url: { url: 'data:image/tiff;base64,AAAA' } }] });
      const events: AzureTurnEvent[] = [];
      await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: (e) => events.push(e) }, { executeTool });
      const toolResultEvent = events.find((e) => e.type === 'tool_result');
      expect(toolResultEvent).toMatchObject({ isError: true });
      expect((toolResultEvent as { content: string }).content).toContain('unsupported image media type');
    });

    it('batches a multi-tool-call turn correctly: all tool messages emitted before a single labeled follow-up covering only the calls that returned images', async () => {
      const firstBody = sseBody(
        toolCallStartChunk(0, 'call_1', 'get_weather'),
        toolCallArgsChunk(0, '{}'),
        toolCallStartChunk(1, 'call_2', 'screenshot'),
        toolCallArgsChunk(1, '{}'),
        toolCallStartChunk(2, 'call_3', 'screenshot_2'),
        toolCallArgsChunk(2, '{}'),
        finishChunk('tool_calls'),
        done(),
      );
      const secondBody = sseBody(finishChunk('stop'), done());
      const fetchMock = vi.fn().mockResolvedValueOnce(okResponse(firstBody)).mockResolvedValueOnce(okResponse(secondBody));
      vi.mocked(pinnedFetch).mockImplementation(fetchMock);
      const executeTool = vi
        .fn()
        .mockResolvedValueOnce({ content: '72F sunny' })
        .mockResolvedValueOnce({ content: [{ type: 'image_url', image_url: { url: pngDataUri } }] })
        .mockResolvedValueOnce({ content: [{ type: 'image_url', image_url: { url: `${pngDataUri}2` } }] });
      await runAzureToolTurn({ apiKey: 'k', baseUrl: 'https://my-resource.openai.azure.com', model: 'gpt-4o-deployment', messages: baseMessages, onEvent: () => {} }, { executeTool });

      const secondCallBody = JSON.parse(fetchMock.mock.calls[1]![0].init.body);
      expect(secondCallBody.messages).toHaveLength(6);
      expect(secondCallBody.messages[2]).toEqual({ role: 'tool', content: '72F sunny', tool_call_id: 'call_1' });
      expect(secondCallBody.messages[3].role).toBe('tool');
      expect(secondCallBody.messages[4].role).toBe('tool');
      expect(secondCallBody.messages[5]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: 'Image output from tool `screenshot` (tool_call_id: call_2):' },
          { type: 'image_url', image_url: { url: pngDataUri } },
          { type: 'text', text: 'Image output from tool `screenshot_2` (tool_call_id: call_3):' },
          { type: 'image_url', image_url: { url: `${pngDataUri}2` } },
        ],
      });
    });
  });
});

describe('unit: providerToolLoopExitReason (azure continuation)', () => {
  it('returns "stop" when finishReason is not "tool_calls"', () => {
    expect(providerToolLoopExitReason({ requestsTools: ({ finishReason: 'stop', toolCalls: [], text: '' }).finishReason === 'tool_calls', toolCallCount: ({ finishReason: 'stop', toolCalls: [], text: '' }).toolCalls.length, toolTurns: 0, maxToolTurns: 8 })).toBe('stop');
  });

  it('returns "stop" when finishReason is "tool_calls" but toolCalls is empty', () => {
    expect(providerToolLoopExitReason({ requestsTools: ({ finishReason: 'tool_calls', toolCalls: [], text: '' }).finishReason === 'tool_calls', toolCallCount: ({ finishReason: 'tool_calls', toolCalls: [], text: '' }).toolCalls.length, toolTurns: 0, maxToolTurns: 8 })).toBe('stop');
  });

  it('returns "max_tool_turns" once toolTurns reaches the ceiling', () => {
    const outcome = { finishReason: 'tool_calls', toolCalls: [{ id: '1', name: 'f', input: {} }], text: '' };
    expect(providerToolLoopExitReason({ requestsTools: outcome.finishReason === 'tool_calls', toolCallCount: outcome.toolCalls.length, toolTurns: 8, maxToolTurns: 8 })).toBe('max_tool_turns');
  });

  it('returns null (continue the loop) when there are pending tool calls under the ceiling', () => {
    const outcome = { finishReason: 'tool_calls', toolCalls: [{ id: '1', name: 'f', input: {} }], text: '' };
    expect(providerToolLoopExitReason({ requestsTools: outcome.finishReason === 'tool_calls', toolCallCount: outcome.toolCalls.length, toolTurns: 2, maxToolTurns: 8 })).toBeNull();
  });
});

describe('unit: buildOpenAiAssistantToolCalls', () => {
  it('builds one { id, type: "function", function: { name, arguments } } entry per call, JSON-stringifying input', () => {
    const calls: AzureToolCall[] = [{ id: 'c1', name: 'f1', input: { a: 1 } }];
    expect(buildOpenAiAssistantToolCalls({ toolCalls: calls })).toEqual([{ id: 'c1', type: 'function', function: { name: 'f1', arguments: '{"a":1}' } }]);
  });

  it('returns an empty array for no calls', () => {
    expect(buildOpenAiAssistantToolCalls({ toolCalls: [] })).toEqual([]);
  });
});

describe('unit: executeOpenAiToolCalls', () => {
  it('runs each call and reduces a string result into a text-only tool message with no follow-up', async () => {
    const executeTool = vi.fn().mockResolvedValue({ content: 'ok' });
    const calls: AzureToolCall[] = [{ id: 'c1', name: 'f1', input: {} }];
    const events: AzureTurnEvent[] = [];
    const outcome = await executeOpenAiToolCalls({ executeTool: executeTool, calls: calls, onEvent: (e) => events.push(e) });
    expect(outcome.toolResultMessages).toEqual([{ role: 'tool', content: 'ok', tool_call_id: 'c1' }]);
    expect(outcome.followUpParts).toEqual([]);
    expect(events).toEqual([{ type: 'tool_result', toolUseId: 'c1', content: 'ok', isError: false }]);
  });

  it('splits an image-carrying result onto a labeled followUpParts entry, leaving the tool message text-only', async () => {
    const imagePart: AzureContentPart = { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } };
    const executeTool = vi.fn().mockResolvedValue({ content: [imagePart] });
    const calls: AzureToolCall[] = [{ id: 'c1', name: 'shot', input: {} }];
    const outcome = await executeOpenAiToolCalls({ executeTool: executeTool, calls: calls, onEvent: () => {} });
    expect(outcome.toolResultMessages[0]).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
    expect(outcome.followUpParts[0]).toEqual({ type: 'text', text: 'Image output from tool `shot` (tool_call_id: c1):' });
    expect(outcome.followUpParts[1]).toEqual(imagePart);
  });

  it('rejects an unsupported image media type, surfacing isError: true in both the event and the tool message', async () => {
    const badPart: AzureContentPart = { type: 'image_url', image_url: { url: 'data:image/bmp;base64,YQ==' } };
    const executeTool = vi.fn().mockResolvedValue({ content: [badPart] });
    const events: AzureTurnEvent[] = [];
    const calls: AzureToolCall[] = [{ id: 'c1', name: 'shot', input: {} }];
    const outcome = await executeOpenAiToolCalls({ executeTool: executeTool, calls: calls, onEvent: (e) => events.push(e) });
    expect(events[0]).toMatchObject({ isError: true });
    expect(outcome.toolResultMessages[0]).toMatchObject({ role: 'tool' });
  });

  it('forwards a plain https image URL untouched: only data URIs are validated because Azure fetches URLs itself', async () => {
    const urlPart: AzureContentPart = { type: 'image_url', image_url: { url: 'https://example.test/shot.png' } };
    const executeTool = vi.fn().mockResolvedValue({ content: [urlPart] });
    const events: AzureTurnEvent[] = [];
    const outcome = await executeOpenAiToolCalls({ executeTool, calls: [{ id: 'c1', name: 'shot', input: {} }], onEvent: (e) => events.push(e) });
    expect(events[0]).toMatchObject({ toolUseId: 'c1', isError: false });
    expect(outcome.followUpParts[1]).toEqual(urlPart);
  });

  it('rejects an image data URI above the 20 MB base64 guard as an isError tool result', async () => {
    const oversized = 'A'.repeat(20 * 1024 * 1024 * 4 / 3 + 8);
    const executeTool = vi.fn().mockResolvedValue({ content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${oversized}` } }] });
    const events: AzureTurnEvent[] = [];
    const outcome = await executeOpenAiToolCalls({ executeTool, calls: [{ id: 'c1', name: 'shot', input: {} }], onEvent: (e) => events.push(e) });
    expect(events[0]).toMatchObject({ isError: true });
    expect((events[0] as { content: string }).content).toContain("image exceeds this adapter's 20 MB base64 size guard");
    expect(outcome.followUpParts).toEqual([]);
  });

  it('rejects a tool result carrying more than 1500 parts before inspecting any of them', async () => {
    const parts: AzureContentPart[] = Array.from({ length: 1501 }, () => ({ type: 'text', text: 'x' }));
    const executeTool = vi.fn().mockResolvedValue({ content: parts });
    const events: AzureTurnEvent[] = [];
    await executeOpenAiToolCalls({ executeTool, calls: [{ id: 'c1', name: 'many', input: {} }], onEvent: (e) => events.push(e) });
    expect(events[0]).toEqual({ type: 'tool_result', toolUseId: 'c1', content: 'tool result rejected: exceeds the 1500-image-per-request guard (1501 parts)', isError: true });
  });

  it('runs multiple calls in order, batching every tool message before any image follow-up', async () => {
    const imagePart: AzureContentPart = { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } };
    const executeTool = vi.fn().mockResolvedValueOnce({ content: 'first' }).mockResolvedValueOnce({ content: [imagePart] });
    const calls: AzureToolCall[] = [
      { id: 'c1', name: 'f1', input: {} },
      { id: 'c2', name: 'f2', input: {} },
    ];
    const outcome = await executeOpenAiToolCalls({ executeTool: executeTool, calls: calls, onEvent: () => {} });
    expect(outcome.toolResultMessages).toHaveLength(2);
    expect(outcome.followUpParts).toHaveLength(2); // label + image, only for c2
  });
});

describe('unit: buildOpenAiToolExchangeMessages', () => {
  it('appends no follow-up message when followUpParts is empty', () => {
    const toolMessages: AzureMessageParam[] = [{ role: 'tool', content: 'ok', tool_call_id: 'c1' }];
    expect(buildOpenAiToolExchangeMessages({ toolResultMessages: toolMessages, followUpParts: [] })).toEqual(toolMessages);
  });

  it('appends exactly one user-role follow-up message carrying every followUpParts entry when non-empty', () => {
    const toolMessages: AzureMessageParam[] = [{ role: 'tool', content: 'ok', tool_call_id: 'c1' }];
    const followUpParts: AzureContentPart[] = [
      { type: 'text', text: 'label' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } },
    ];
    const result = buildOpenAiToolExchangeMessages({ toolResultMessages: toolMessages, followUpParts: followUpParts });
    expect(result).toEqual([...toolMessages, { role: 'user', content: followUpParts }]);
  });
});
