import { dispatchVendorRequest } from '../../vendor-adapter.js';
import { createBuiltinVendorAdapterRegistry } from '../../vendor-registry.js';
import { createNodeMediaHttpClient, nodeMediaGuardedFetch } from '../../node.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RenderContext } from '../../types.js';
import { testHttpClient } from '../../__tests__/outbound-fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function baseCtx(overrides: Partial<RenderContext> = {}): RenderContext {
  return {
    httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch,
    surface: 'image',
    model: 'gemini-3.1-flash-image-preview',
    wireModel: 'gemini-3.1-flash-image-preview',
    prompt: 'a red bicycle',
    aspect: '1:1',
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

function contentResponse(b64: string): Response {
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: b64 } }] } }] }),
    { status: 200 },
  );
}

describe('renderNanoBananaImage', () => {
    it('throws a clear error when no API key is configured', async () => {
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: {} })).rejects.toThrow(/no Nano Banana credential/);
    });
    it('posts to the official Google endpoint with x-goog-api-key and decodes inlineData', async () => {
        const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
            expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image-preview:generateContent');
            const headers = init.headers as Record<string, string>;
            expect(headers['x-goog-api-key']).toBe('g-key');
            expect(headers.authorization).toBeUndefined();
            const body = JSON.parse(init.body as string);
            expect(body.contents[0].parts[0].text).toBe('a red bicycle');
            expect(body.generationConfig.imageConfig.aspectRatio).toBe('1:1');
            return contentResponse(Buffer.from('img-bytes').toString('base64'));
        });
        vi.stubGlobal('fetch', fetchMock);
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key' } });
        expect(result.bytes.toString('utf8')).toBe('img-bytes');
        expect(result.providerNote).toContain('nano-banana/gemini-3.1-flash-image-preview');
        expect(result.suggestedExt).toBe('.png');
    });
    it('uses an Authorization: Bearer header for a non-official (custom gateway) baseUrl', async () => {
        const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
            expect(url).toBe('https://gateway.example.com/v1beta/models/gemini-3.1-flash-image-preview:generateContent');
            const headers = init.headers as Record<string, string>;
            expect(headers.authorization).toBe('Bearer g-key');
            expect(headers['x-goog-api-key']).toBeUndefined();
            return contentResponse(Buffer.from('x').toString('base64'));
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key', baseUrl: 'https://gateway.example.com/' } });
    });
    it('falls back to an Authorization header when baseUrl is not a parseable URL at the injected client boundary', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            const headers = init.headers as Record<string, string>;
            expect(headers.authorization).toBe('Bearer g-key');
            return contentResponse(Buffer.from('x').toString('base64'));
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx({ httpClient: testHttpClient(fetchMock), guardedFetch: nodeMediaGuardedFetch }), credentials: { apiKey: 'g-key', baseUrl: 'not a url' } });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    it('rejects an unparseable baseUrl before transport I/O with the default guarded client', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key', baseUrl: 'not a url' } })).rejects.toThrow(/^Invalid URL$/);
        expect(fetchMock).not.toHaveBeenCalled();
    });
    it('prefers credentials.model over ctx.wireModel, and falls back to the default model when neither is set', async () => {
        const fetchMock = vi.fn(async (url: string) => {
            expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/custom-model:generateContent');
            return contentResponse(Buffer.from('x').toString('base64'));
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key', model: 'custom-model' } });
        const fetchMock2 = vi.fn(async (url: string) => {
            expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image-preview:generateContent');
            return contentResponse(Buffer.from('x').toString('base64'));
        });
        vi.stubGlobal('fetch', fetchMock2);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx({ wireModel: '' }), credentials: { apiKey: 'g-key' } });
    });
    it('maps every recognized aspect and defaults an unrecognized one to 1:1', async () => {
        const aspects = ['1:1', '16:9', '9:16', '4:3', '3:4', undefined, 'not-an-aspect'] as const;
        for (const aspect of aspects) {
            const expected = aspect === '1:1' || aspect === '16:9' || aspect === '9:16' || aspect === '4:3' || aspect === '3:4' ? aspect : '1:1';
            const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
                const body = JSON.parse(init.body as string);
                expect(body.generationConfig.imageConfig.aspectRatio).toBe(expected);
                return contentResponse(Buffer.from('x').toString('base64'));
            });
            vi.stubGlobal('fetch', fetchMock);
            await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx({ aspect }), credentials: { apiKey: 'g-key' } });
        }
    });
    it('surfaces a tagged error on a non-OK response', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('quota exceeded', { status: 429 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key' } })).rejects.toThrow(/nano-banana image 429/);
    });
    it('surfaces a tagged error on a non-JSON response', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key' } })).rejects.toThrow(/non-JSON response/);
    });
    it('throws when candidates is missing or not an array', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key' } })).rejects.toThrow(/missing candidates/);
    });
    it('throws the missing-inlineData message when candidates is a non-array object', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ candidates: { content: { parts: [] } } }), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key' } })).rejects.toThrow(/^nano-banana image response missing candidates/);
    });
    it('throws when a candidate has no parts array', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: {} }] }), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key' } })).rejects.toThrow(/missing candidates/);
    });
    it('throws when no part has inlineData.data', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'no image here' }] } }] }), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key' } })).rejects.toThrow(/missing candidates/);
    });
    it('throws the exact missing-inlineData message for a JSON null body', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('null', { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key' } })).rejects.toThrow(/^nano-banana image response missing candidates\[\]\.content\.parts\[\]\.inlineData\.data$/);
    });
    it('skips null candidates/parts, empty and non-string data, and takes the first later inline image', async () => {
        const later = Buffer.from('later').toString('base64');
        const body = { candidates: [null, { content: null }, { content: { parts: [null, { inlineData: { data: '' } }, { inlineData: { data: 7 } }] } }, { content: { parts: [{ inlineData: { data: later } }, { inlineData: { data: Buffer.from('last').toString('base64') } }] } }] };
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key' } });
        expect(result.bytes.toString('utf8')).toBe('later');
    });
    it('does not accept the snake_case inline_data field', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inline_data: { data: Buffer.from('s').toString('base64') } }] } }] }), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'g-key' } })).rejects.toThrow(/missing candidates/);
    });
    it('treats an inherited object key as an unrecognized aspect (1:1)', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            expect(JSON.parse(init.body as string).generationConfig.imageConfig.aspectRatio).toBe('1:1');
            return contentResponse(Buffer.from('x').toString('base64'));
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx({ aspect: 'constructor' }), credentials: { apiKey: 'g-key' } });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    it('reports the providerNote with the wire model, aspect and fixed 1K size', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => contentResponse(Buffer.from('abc').toString('base64'))));
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'nanobanana', routeKey: 'image' })!, ctx: baseCtx({ aspect: '16:9' }), credentials: { apiKey: 'g-key' } });
        expect(result.providerNote).toBe('nano-banana/gemini-3.1-flash-image-preview · 16:9 · 1K · 3 bytes');
    });
});

vi.mock('@jini-ai/platform/http/guarded', async (importOriginal) => {
  const original = await importOriginal<typeof import('@jini-ai/platform/http/guarded')>();
  const { testNodeGuardedHttpPorts } = await import('../../__tests__/outbound-fixtures.js');
  return { ...original, createNodeGuardedHttpPorts: testNodeGuardedHttpPorts };
});
