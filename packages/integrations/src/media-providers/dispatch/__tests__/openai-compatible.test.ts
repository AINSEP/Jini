import { createNodeMediaHttpClient, nodeMediaGuardedFetch } from '../node.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bytesFromOpenAICompatibleData,
  buildOpenAICompatibleGenerationUrl,
  buildOpenAIImageEditUrl,
  buildOpenAIImageUrl,
  buildOpenAISpeechUrl,
  buildOpenAIVideoUrl,
  detectAzureEndpoint,
  jsonPostInit,
  normalizeOpenAICompatiblePath,
  openaiSizeFor,
  parseOpenAICompatibleJson,
  resolveSpeechFormat,
  sniffImageExt,
  truncate,
  withRequestInit,
} from '../openai-compatible.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('truncate', () => {
  it('returns the string unchanged when within the limit', () => {
    expect(truncate({ s: 'hello', n: 10 })).toBe('hello');
  });

  it('truncates and appends an ellipsis when over the limit', () => {
    expect(truncate({ s: 'hello world', n: 5 })).toBe('hell…');
  });

  it('coerces non-string/nullish input to a string', () => {
    expect(truncate({ s: undefined, n: 10 })).toBe('');
    expect(truncate({ s: 123, n: 10 })).toBe('123');
  });
});

describe('withRequestInit', () => {
  it('merges ctx.requestInit under an explicit init, with init winning on overlap', () => {
    const dispatcher = {};
    const merged = withRequestInit({ requestInit: { dispatcher } }, { method: 'POST' });
    expect(merged).toEqual({ dispatcher, method: 'POST' });
  });

  it('defaults to ctx.requestInit alone when no explicit init is given', () => {
    const dispatcher = {};
    expect(withRequestInit({ requestInit: { dispatcher } })).toEqual({ dispatcher });
  });
});

describe('jsonPostInit', () => {
  it('sends no authorization header without an apiKey, keeps the request init and serializes the body', () => {
    const dispatcher = {};
    expect(jsonPostInit({ ctx: { requestInit: { dispatcher } }, body: { prompt: 'cat' } })).toEqual({
      dispatcher, method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"prompt":"cat"}',
    });
  });

  it('adds a bearer header for an apiKey and lets caller headers override the defaults', () => {
    expect(jsonPostInit({ ctx: { requestInit: {} }, body: [1] }, { apiKey: 'test-key', headers: { 'content-type': 'application/vnd.test+json', 'x-extra': 'yes' } })).toEqual({
      method: 'POST', headers: { authorization: 'Bearer test-key', 'content-type': 'application/vnd.test+json', 'x-extra': 'yes' }, body: '[1]',
    });
  });
});

describe('sniffImageExt', () => {
  it('recognises GIF and AVIF instead of naming them PNG', () => {
    expect(sniffImageExt({ bytes: Buffer.from('GIF89a\x01\x00') })).toBe('.gif');
    expect(sniffImageExt({ bytes: Buffer.from('\0\0\0\x14ftypavif\0\0\0\0mif1', 'latin1') })).toBe('.avif');
    // A video or a PDF is not an image format this can name.
    expect(sniffImageExt({ bytes: Buffer.from('\0\0\0\x10ftypmp42\0\0\0\0', 'latin1') })).toBe('.png');
  });

  it('detects jpeg magic bytes', () => {
    expect(sniffImageExt({ bytes: Buffer.from([0xff, 0xd8, 0xff, 0x00]) })).toBe('.jpg');
  });

  it('detects png magic bytes', () => {
    expect(sniffImageExt({ bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]) })).toBe('.png');
  });

  it('detects webp (RIFF....WEBP)', () => {
    const bytes = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP', 'ascii')]);
    expect(sniffImageExt({ bytes })).toBe('.webp');
  });

  it('defaults to png for unrecognized bytes', () => {
    expect(sniffImageExt({ bytes: Buffer.from([1, 2, 3]) })).toBe('.png');
  });

  it('detects jpeg from exactly the three magic bytes', () => {
    expect(sniffImageExt({ bytes: Buffer.from([0xff, 0xd8, 0xff]) })).toBe('.jpg');
  });

  it('does not detect jpeg from a two-byte prefix (defaults to png)', () => {
    expect(sniffImageExt({ bytes: Buffer.from([0xff, 0xd8]) })).toBe('.png');
  });

  it('does not detect jpeg when the third byte differs', () => {
    expect(sniffImageExt({ bytes: Buffer.from([0xff, 0xd8, 0x00]) })).toBe('.png');
  });

  it('defaults to png for an empty buffer', () => {
    expect(sniffImageExt({ bytes: Buffer.alloc(0) })).toBe('.png');
  });

  it('does not treat a RIFF header shorter than 12 bytes as webp', () => {
    const bytes = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEB', 'ascii')]);
    expect(sniffImageExt({ bytes })).toBe('.png');
  });

  it('does not treat RIFF....WEBX as webp', () => {
    const bytes = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBX', 'ascii')]);
    expect(sniffImageExt({ bytes })).toBe('.png');
  });

  it('does not treat RIFX....WEBP as webp', () => {
    const bytes = Buffer.concat([Buffer.from('RIFX', 'ascii'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP', 'ascii')]);
    expect(sniffImageExt({ bytes })).toBe('.png');
  });

  it('detects jpeg ahead of any other signature check', () => {
    const bytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(9)]);
    expect(sniffImageExt({ bytes })).toBe('.jpg');
  });
});

describe('resolveSpeechFormat', () => {
  it('defaults to mp3 when undefined', () => {
    expect(resolveSpeechFormat({ requested: undefined })).toBe('mp3');
  });

  it('passes through a recognized format', () => {
    expect(resolveSpeechFormat({ requested: 'wav' })).toBe('wav');
    expect(resolveSpeechFormat({ requested: 'opus' })).toBe('opus');
  });
});

describe('detectAzureEndpoint', () => {
  it('detects *.azure.com hosts', () => {
    expect(detectAzureEndpoint({ baseUrl: 'https://x.cognitiveservices.azure.com/openai/deployments/gpt-image-2' })).toBe(true);
    expect(detectAzureEndpoint({ baseUrl: 'https://x.openai.azure.com/openai/deployments/foo' })).toBe(true);
  });

  it('detects /openai/deployments/ path segments regardless of host', () => {
    expect(detectAzureEndpoint({ baseUrl: '/openai/deployments/foo?api-version=2024-02-01' })).toBe(true);
  });

  it('returns false for the standard OpenAI endpoint and local URLs', () => {
    expect(detectAzureEndpoint({ baseUrl: 'https://api.openai.com/v1' })).toBe(false);
    expect(detectAzureEndpoint({ baseUrl: 'http://localhost:8080/v1' })).toBe(false);
  });

  it('returns false for non-string/empty input', () => {
    expect(detectAzureEndpoint({ baseUrl: '' })).toBe(false);
    expect(detectAzureEndpoint({ baseUrl: undefined as unknown as string })).toBe(false);
  });
});

describe('normalizeOpenAICompatiblePath', () => {
  it('appends /images/generations when the path has no suffix', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1', endpoint: 'images', mode: 'generations' })).toBe('/v1/images/generations');
  });

  it('rewrites /images/generations -> /images/edits when mode is edits', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1/images/generations', endpoint: 'images', mode: 'edits' })).toBe('/v1/images/edits');
  });

  it('rewrites /images/edits -> /images/generations when mode is generations', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1/images/edits', endpoint: 'images', mode: 'generations' })).toBe('/v1/images/generations');
  });

  it('is idempotent when the path already ends in the target suffix', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1/images/generations', endpoint: 'images', mode: 'generations' })).toBe('/v1/images/generations');
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1/images/edits', endpoint: 'images', mode: 'edits' })).toBe('/v1/images/edits');
  });

  it('videos has no edits suffix, so edits mode still appends /videos/generations', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1', endpoint: 'videos', mode: 'edits' })).toBe('/v1/videos/generations');
  });

  it('videos already ending in /videos/generations with edits mode falls through to the unchanged path (no edits suffix to rewrite to)', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1/videos/generations', endpoint: 'videos', mode: 'edits' })).toBe('/v1/videos/generations');
  });
});

describe('normalizeOpenAICompatiblePath edge cases', () => {
  it('strips every trailing slash before matching a suffix', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1/images/generations///', endpoint: 'images', mode: 'generations' })).toBe('/v1/images/generations');
  });

  it('appends /images/edits to a bare path in edits mode', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1/', endpoint: 'images', mode: 'edits' })).toBe('/v1/images/edits');
  });

  it('appends /images/generations to an empty path', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '', endpoint: 'images', mode: 'generations' })).toBe('/images/generations');
  });

  it('keeps an /images/edits path in edits mode', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1/images/edits/', endpoint: 'images', mode: 'edits' })).toBe('/v1/images/edits');
  });

  it('does not treat /images/edits as a known suffix for the videos endpoint', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1/images/edits', endpoint: 'videos', mode: 'generations' })).toBe('/v1/images/edits/videos/generations');
  });

  it('keeps a /videos/generations path in generations mode', () => {
    expect(normalizeOpenAICompatiblePath({ pathname: '/v1/videos/generations', endpoint: 'videos', mode: 'generations' })).toBe('/v1/videos/generations');
  });
});

describe('buildOpenAICompatibleGenerationUrl / buildOpenAIImageUrl / buildOpenAIImageEditUrl / buildOpenAIVideoUrl', () => {
  it('builds a standard images generations URL', () => {
    expect(buildOpenAIImageUrl({ baseUrl: 'https://api.openai.com/v1', isAzure: false })).toBe('https://api.openai.com/v1/images/generations');
  });

  it('appends the default azure api-version when azure and none supplied', () => {
    const url = buildOpenAIImageUrl({ baseUrl: 'https://x.openai.azure.com/openai/deployments/gpt-image-2', isAzure: true });
    expect(url).toContain('/images/generations');
    expect(url).toContain('api-version=2024-02-01');
  });

  it('preserves a caller-supplied api-version instead of overriding it', () => {
    const url = buildOpenAIImageUrl({ baseUrl: 'https://x.openai.azure.com/openai/deployments/gpt-image-2?api-version=2025-01-01', isAzure: true });
    expect(url).toContain('api-version=2025-01-01');
    expect(url).not.toContain('2024-02-01');
  });

  it('falls back to naive concat on an unparseable base URL', () => {
    expect(buildOpenAICompatibleGenerationUrl({ baseUrl: 'not a url', endpoint: 'images' })).toBe('not a url/images/generations');
  });

  it('buildOpenAIImageUrl falls back to naive concat when even the fallback string is not a parseable URL', () => {
    // buildOpenAICompatibleGenerationUrl('not a url', 'images') itself returns
    // the non-URL string 'not a url/images/generations' via its own catch;
    // wrapping THAT in `new URL(...)` inside buildOpenAIImageUrl throws too,
    // exercising buildOpenAIImageUrl's own separate catch block.
    expect(buildOpenAIImageUrl({ baseUrl: 'not a url', isAzure: false })).toBe('not a url/images/generations');
  });

  it('builds the images/edits URL', () => {
    expect(buildOpenAIImageEditUrl({ baseUrl: 'https://api.openai.com/v1' })).toBe('https://api.openai.com/v1/images/edits');
  });

  it('buildOpenAIImageEditUrl falls back to naive concat on an unparseable base URL', () => {
    expect(buildOpenAIImageEditUrl({ baseUrl: 'not a url' })).toBe('not a url/images/edits');
  });

  it('builds the videos/generations URL', () => {
    expect(buildOpenAIVideoUrl({ baseUrl: 'https://api.imagerouter.io/v1/openai' })).toBe('https://api.imagerouter.io/v1/openai/videos/generations');
  });
});

describe('buildOpenAISpeechUrl', () => {
  it('appends /audio/speech to the base URL', () => {
    expect(buildOpenAISpeechUrl({ baseUrl: 'https://api.openai.com/v1', isAzure: false })).toBe('https://api.openai.com/v1/audio/speech');
  });

  it('appends the default azure api-version when azure and none supplied', () => {
    const url = buildOpenAISpeechUrl({ baseUrl: 'https://x.openai.azure.com/openai/deployments/tts', isAzure: true });
    expect(url).toContain('/audio/speech');
    expect(url).toContain('api-version=2024-02-01');
  });

  it('falls back to naive concat on an unparseable base URL', () => {
    expect(buildOpenAISpeechUrl({ baseUrl: 'not a url', isAzure: false })).toBe('not a url/audio/speech');
  });
});

describe('openaiSizeFor', () => {
  it('picks a size tuned to the aspect ratio for gpt-image-* models', () => {
    expect(openaiSizeFor({ model: 'gpt-image-2' }, { aspect: '16:9' })).toBe('1792x1024');
    expect(openaiSizeFor({ model: 'gpt-image-2' }, { aspect: '9:16' })).toBe('1024x1792');
    expect(openaiSizeFor({ model: 'gpt-image-2' }, { aspect: '4:3' })).toBe('1408x1056');
    expect(openaiSizeFor({ model: 'gpt-image-2' }, { aspect: '3:4' })).toBe('1056x1408');
    expect(openaiSizeFor({ model: 'gpt-image-2' }, { aspect: undefined })).toBe('1024x1024');
  });

  it('picks a size for dall-e-3', () => {
    expect(openaiSizeFor({ model: 'dall-e-3' }, { aspect: '16:9' })).toBe('1792x1024');
    expect(openaiSizeFor({ model: 'dall-e-3' }, { aspect: '9:16' })).toBe('1024x1792');
    expect(openaiSizeFor({ model: 'dall-e-3' }, { aspect: undefined })).toBe('1024x1024');
  });

  it('dall-e-2 only supports the square size', () => {
    expect(openaiSizeFor({ model: 'dall-e-2' }, { aspect: '16:9' })).toBe('1024x1024');
  });

  it('gpt-image-* falls back to the square size for an unlisted aspect', () => {
    expect(openaiSizeFor({ model: 'gpt-image-1' }, { aspect: '21:9' })).toBe('1024x1024');
  });

  it('dall-e-3 does not use the gpt-image 4:3 / 3:4 sizes', () => {
    expect(openaiSizeFor({ model: 'dall-e-3' }, { aspect: '4:3' })).toBe('1024x1024');
    expect(openaiSizeFor({ model: 'dall-e-3' }, { aspect: '3:4' })).toBe('1024x1024');
  });

  it('matches the gpt-image- family by prefix only (a non-prefixed id gets the square size)', () => {
    expect(openaiSizeFor({ model: 'my-gpt-image-2' }, { aspect: '16:9' })).toBe('1024x1024');
  });

  it('matches dall-e-3 exactly (a suffixed id gets the square size)', () => {
    expect(openaiSizeFor({ model: 'dall-e-3-hd' }, { aspect: '16:9' })).toBe('1024x1024');
  });
});

describe('parseOpenAICompatibleJson', () => {
  it('parses a JSON body on a successful response', async () => {
    const resp = new Response(JSON.stringify({ ok: true }), { status: 200 });
    await expect(parseOpenAICompatibleJson({ resp, providerTag: 'test' })).resolves.toEqual({ ok: true });
  });

  it('throws a provider-tagged, truncated error on a non-OK status', async () => {
    const resp = new Response('x'.repeat(500), { status: 500 });
    await expect(parseOpenAICompatibleJson({ resp, providerTag: 'test' })).rejects.toThrow(/^test 500: x+…$/);
  });

  it('throws a clear error on a non-JSON body', async () => {
    const resp = new Response('not json', { status: 200 });
    await expect(parseOpenAICompatibleJson({ resp, providerTag: 'test' })).rejects.toThrow(/non-JSON response/);
  });
});

describe('bytesFromOpenAICompatibleData', () => {
  it('decodes a plain base64 b64_json entry', async () => {
    const b64 = Buffer.from('hello').toString('base64');
    const bytes = await bytesFromOpenAICompatibleData({ data: { data: [{ b64_json: b64 }] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch });
    expect(bytes.toString('utf8')).toBe('hello');
  });

  it('strips a data-URL prefix from b64_json before decoding', async () => {
    const b64 = Buffer.from('hello').toString('base64');
    const bytes = await bytesFromOpenAICompatibleData({ data: { data: [{ b64_json: `data:image/png;base64,${b64}` }] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch });
    expect(bytes.toString('utf8')).toBe('hello');
  });

  it('fetches from a url entry when b64_json is absent', async () => {
    const fetchMock = vi.fn(async () => new Response(Buffer.from('bytes-from-url'), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const bytes = await bytesFromOpenAICompatibleData({ data: { data: [{ url: 'https://example.com/x.png' }] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch });
    expect(bytes.toString('utf8')).toBe('bytes-from-url');
    // Not an exact-equality match on the whole init object: the guarded client forwards its
    // deadline `signal` even when the caller passed none, preserving the backstop introduced by
    // the 2026-08-16 failure-mode audit (Finding 2). Assert URL plus signal presence here.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0] as [string, RequestInit] | undefined;
    if (!call) throw new Error('expected fetch to have been called');
    const [calledUrl, calledInit] = call;
    expect(calledUrl).toBe('https://example.com/x.png');
    expect(calledInit.signal).toBeInstanceOf(AbortSignal);
  });

  it('throws when the url fetch fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 502 })));
    await expect(bytesFromOpenAICompatibleData({ data: { data: [{ url: 'https://example.com/x.png' }] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/media fetch 502/);
  });

  it('throws when data[0] is missing', async () => {
    await expect(bytesFromOpenAICompatibleData({ data: { data: [] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/no data\[0\]/);
    await expect(bytesFromOpenAICompatibleData({ data: {}, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/no data\[0\]/);
  });

  it('throws when the entry has neither b64_json nor url', async () => {
    await expect(bytesFromOpenAICompatibleData({ data: { data: [{}] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/neither b64_json nor url/);
  });

  it('throws no data[0] for a null response body', async () => {
    await expect(bytesFromOpenAICompatibleData({ data: null, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/^test response had no data\[0\]$/);
  });

  it('throws no data[0] when `data` is not an array', async () => {
    await expect(bytesFromOpenAICompatibleData({ data: { data: { b64_json: 'aGk=' } }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/^test response had no data\[0\]$/);
  });

  it('throws no data[0] when data[0] is null', async () => {
    await expect(bytesFromOpenAICompatibleData({ data: { data: [null] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/^test response had no data\[0\]$/);
  });

  it('throws no data[0] for a non-object response body', async () => {
    await expect(bytesFromOpenAICompatibleData({ data: 'oops', providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/^test response had no data\[0\]$/);
  });

  it('falls through to url when b64_json is an empty string', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(Buffer.from('via-url'), { status: 200 })));
    const bytes = await bytesFromOpenAICompatibleData({ data: { data: [{ b64_json: '', url: 'https://example.com/x.png' }] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch });
    expect(bytes.toString('utf8')).toBe('via-url');
  });

  it('prefers b64_json over url when both are present', async () => {
    const fetchMock = vi.fn(async () => new Response(Buffer.from('via-url'), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const b64 = Buffer.from('inline').toString('base64');
    const bytes = await bytesFromOpenAICompatibleData({ data: { data: [{ b64_json: b64, url: 'https://example.com/x.png' }] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch });
    expect(bytes.toString('utf8')).toBe('inline');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('strips only up to the first comma of a b64_json data URL', async () => {
    const bytes = await bytesFromOpenAICompatibleData({ data: { data: [{ b64_json: 'data:x,aGk=,aGk=' }] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch });
    expect(bytes).toEqual(Buffer.from('aGk=,aGk=', 'base64'));
  });

  it('treats a non-string b64_json and an empty url as neither', async () => {
    await expect(bytesFromOpenAICompatibleData({ data: { data: [{ b64_json: 42, url: '' }] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/^test response had neither b64_json nor url$/);
  });

  it('treats a non-string url as neither', async () => {
    await expect(bytesFromOpenAICompatibleData({ data: { data: [{ url: 42 }] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/^test response had neither b64_json nor url$/);
  });

  it('reports the tagged media-fetch status when the url fetch is not ok', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    await expect(bytesFromOpenAICompatibleData({ data: { data: [{ url: 'https://example.com/x.png' }] }, providerTag: 'acme' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch })).rejects.toThrow(/^acme media fetch 404$/);
  });

  it('refuses a caller requestInit dispatcher for the url fetch before any request is made', async () => {
    const fetchMock = vi.fn(async () => new Response(Buffer.from('ok'), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    // Opaque marker object: the guarded outbound client refuses any dispatcher, so no real undici Dispatcher is needed.
    const dispatcher = {};
    await expect(
      bytesFromOpenAICompatibleData({ data: { data: [{ url: 'https://example.com/x.png' }] }, providerTag: 'test' }, { httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch, ...{ requestInit: { dispatcher } } }),
    ).rejects.toThrow('Configure media connection pooling on the guarded HTTP client');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

vi.mock('@jini-ai/platform/http/guarded', async (importOriginal) => {
  const original = await importOriginal<typeof import('@jini-ai/platform/http/guarded')>();
  const { testNodeGuardedHttpPorts } = await import('./outbound-fixtures.js');
  return { ...original, createNodeGuardedHttpPorts: testNodeGuardedHttpPorts };
});
