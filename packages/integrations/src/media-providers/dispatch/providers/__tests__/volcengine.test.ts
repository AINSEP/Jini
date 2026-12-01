import { dispatchVendorRequest } from '../../vendor-adapter.js';
import { createBuiltinVendorAdapterRegistry } from '../../vendor-registry.js';
import { createNodeMediaHttpClient, nodeMediaGuardedFetch } from '../../node.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RenderContext } from '../../types.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function baseCtx(overrides: Partial<RenderContext> = {}): RenderContext {
  return {
    httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch,
    surface: 'image',
    model: 'doubao-seedream-3-0-t2i-250415',
    wireModel: 'doubao-seedream-3-0-t2i-250415',
    prompt: 'a mountain lake at dawn',
    aspect: '16:9',
    length: undefined,
    duration: undefined,
    voice: '',
    audioKind: undefined,
    language: '',
    loop: false,
    promptInfluence: undefined,
    imageRef: null,
    requestInit: {},
    speechFormat: 'mp3',
    ...overrides,
  };
}

describe('renderVolcengineImage', () => {
    it('throws a clear error when no API key is configured', async () => {
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'volcengine', routeKey: 'image' })!, ctx: baseCtx(), credentials: {} })).rejects.toThrow(/no Volcengine Ark credential/);
    });
    it('posts to the default base URL with a b64_json response_format request and decodes the response', async () => {
        const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
            expect(url).toBe('https://ark.cn-beijing.volces.com/api/v3/images/generations');
            const body = JSON.parse(init.body as string);
            expect(body.model).toBe('doubao-seedream-3-0-t2i-250415');
            expect(body.prompt).toBe('a mountain lake at dawn');
            expect(body.response_format).toBe('b64_json');
            // openaiSizeFor only special-cases gpt-image-*/dall-e-3 catalog ids;
            // a Volcengine catalog id falls through to the default 1024x1024
            // regardless of the requested aspect — a genuine origin quirk, not a
            // test bug (see the module doc comment).
            expect(body.size).toBe('1024x1024');
            expect((init.headers as Record<string, string>).authorization).toBe('Bearer ark-test');
            return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('img-bytes').toString('base64') }] }), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'volcengine', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ark-test' } });
        expect(result.bytes.toString('utf8')).toBe('img-bytes');
        expect(result.providerNote).toBe('volcengine/doubao-seedream-3-0-t2i-250415 · 16:9 · 9 bytes');
        // Unlike grok.ts, this is hardcoded to .png (never sniffed) — matching
        // the origin exactly (Seedream/Seededit are documented to always
        // return PNG bytes).
        expect(result.suggestedExt).toBe('.png');
    });
    it('honors a caller-supplied baseUrl (trailing slash stripped)', async () => {
        const fetchMock = vi.fn(async (url: string) => {
            expect(url).toBe('https://custom.ark.example.com/images/generations');
            return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('x').toString('base64') }] }), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'volcengine', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ark-test', baseUrl: 'https://custom.ark.example.com/' } });
    });
    it('fetches the bytes through the SSRF guard when the response returns a public url instead of b64_json', async () => {
        const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
            if (url === 'https://ark.cn-beijing.volces.com/api/v3/images/generations') {
                return new Response(JSON.stringify({ data: [{ url: 'https://cdn.example.com/image.png' }] }), { status: 200 });
            }
            if (url === 'https://cdn.example.com/image.png') {
                expect(init.redirect).toBe('error');
                return new Response(Buffer.from('remote-bytes'), { status: 200 });
            }
            throw new Error(`unexpected fetch: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'volcengine', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ark-test' } });
        expect(result.bytes.toString('utf8')).toBe('remote-bytes');
    });
    it('refuses a metadata download url before issuing the asset request', async () => {
        const fetchMock = vi.fn(async (url: string) => {
            expect(url).toBe('https://ark.cn-beijing.volces.com/api/v3/images/generations');
            return new Response(JSON.stringify({ data: [{ url: 'http://169.254.169.254/latest/meta-data/' }] }), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'volcengine', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ark-test' } })).rejects.toThrow("egress to '169.254.169.254' (169.254.169.254) rejected: resolved address is link-local");
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    it('surfaces a tagged error on a non-OK response', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('bad request', { status: 400 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'volcengine', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ark-test' } })).rejects.toThrow(/volcengine image 400/);
    });
});

vi.mock('@jini-ai/platform/http/guarded', async (importOriginal) => {
  const original = await importOriginal<typeof import('@jini-ai/platform/http/guarded')>();
  const { testNodeGuardedHttpPorts } = await import('../../__tests__/outbound-fixtures.js');
  return { ...original, createNodeGuardedHttpPorts: testNodeGuardedHttpPorts };
});
