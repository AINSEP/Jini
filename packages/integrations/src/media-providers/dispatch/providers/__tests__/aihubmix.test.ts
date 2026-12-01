import { AIHUBMIX_APP_CODE } from '../aihubmix-shared.js';
import { dispatchVendorRequest } from '../../vendor-adapter.js';
import { createBuiltinVendorAdapterRegistry } from '../../vendor-registry.js';
import { createNodeMediaHttpClient, nodeMediaGuardedFetch } from '../../node.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RenderContext } from '../../types.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function baseCtx(overrides: Partial<RenderContext> = {}): RenderContext {
  return {
    httpClient: createNodeMediaHttpClient({}), guardedFetch: nodeMediaGuardedFetch,
    surface: 'image',
    model: 'aihubmix-gpt-image-1',
    wireModel: 'aihubmix-gpt-image-1',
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

describe('renderAIHubMixImage', () => {
    it('throws a clear error when no API key is configured', async () => {
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: {} })).rejects.toThrow(/no AIHubMix credential/);
    });
    it('resolves the wire model from ctx.wireModel via the aihubmix- prefix map and posts to /images/generations', async () => {
        const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
            expect(url).toBe('https://aihubmix.com/v1/images/generations');
            const body = JSON.parse(init.body as string);
            expect(body.model).toBe('gpt-image-1');
            expect(body.quality).toBe('high');
            expect(body.response_format).toBeUndefined();
            const headers = init.headers as Record<string, string>;
            expect(headers.authorization).toBe('Bearer ahm-test');
            expect(new Headers(headers).get('APP-Code')).toBe('DMCY9912');
            return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('img-bytes').toString('base64') }] }), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } });
        expect(result.bytes.toString('utf8')).toBe('img-bytes');
        expect(result.providerNote).toBe('aihubmix/gpt-image-1 · 1:1 · 9 bytes');
        expect(result.suggestedExt).toBe('.png');
    });
    it('prefers credentials.model over ctx.wireModel when resolving the wire model', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            expect(JSON.parse(init.body as string).model).toBe('dall-e-3');
            return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('x').toString('base64') }] }), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test', model: 'aihubmix-dall-e-3' } });
    });
    it('applies dall-e-3 quality/response_format fields', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            const body = JSON.parse(init.body as string);
            expect(body.quality).toBe('hd');
            expect(body.response_format).toBe('b64_json');
            return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('x').toString('base64') }] }), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test', model: 'aihubmix-dall-e-3' } });
    });
    it('applies "standard" quality for a dall-e-* model that is not dall-e-3', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            expect(JSON.parse(init.body as string).quality).toBe('standard');
            return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('x').toString('base64') }] }), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        // Not in AIHUBMIX_WIRE_MODELS, so aihubmixWireModel falls back to a
        // plain aihubmix- prefix strip: dall-e-2.
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test', model: 'aihubmix-dall-e-2' } });
    });
    it('fetches the bytes when the response returns a url instead of b64_json (through the SSRF guard)', async () => {
        const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
            if (url === 'https://aihubmix.com/v1/images/generations') {
                return new Response(JSON.stringify({ data: [{ url: 'http://203.0.113.7/x.png' }] }), { status: 200 });
            }
            if (url === 'http://203.0.113.7/x.png') {
                expect(init.redirect).toBe('error');
                return new Response(Buffer.from('remote-bytes'), { status: 200 });
            }
            throw new Error(`unexpected fetch: ${url}`);
        });
        vi.stubGlobal('fetch', fetchMock);
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } });
        expect(result.bytes.toString('utf8')).toBe('remote-bytes');
    });
    it('rejects an SSRF-blocked download url without ever fetching it', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ url: 'http://192.168.1.1/x.png' }] }), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow("egress to '192.168.1.1' (192.168.1.1) rejected: resolved address is private");
    });
    it('throws when the url-fetch fallback response is not ok', async () => {
        const fetchMock = vi.fn(async (url: string) => {
            if (url === 'https://aihubmix.com/v1/images/generations') {
                return new Response(JSON.stringify({ data: [{ url: 'http://203.0.113.7/x.png' }] }), { status: 200 });
            }
            return new Response('', { status: 502 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow(/aihubmix image fetch 502/);
    });
    it('throws a truncated, tagged error on a non-OK response', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('bad request', { status: 400 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow(/^aihubmix 400: bad request$/);
    });
    it('throws a clear error on a non-JSON response body', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow(/aihubmix non-JSON response/);
    });
    it('throws when data.data is not an array at all', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: 'nope' }), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow(/no data\[0\]/);
    });
    it('throws when the response has no data[0]', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow(/no data\[0\]/);
    });
    it('throws when the entry has neither b64_json nor url', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{}] }), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow(/neither b64_json nor url/);
    });
    describe('gemini-family models', () => {
        it('redirects to the Gemini-native path and posts x-goog-api-key + APP-Code headers', async () => {
            const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
                expect(url).toBe('https://aihubmix.com/gemini/v1beta/models/gemini-3-pro-image-preview:generateContent');
                const headers = init.headers as Record<string, string>;
                expect(headers['x-goog-api-key']).toBe('ahm-test');
                expect(new Headers(headers).get('APP-Code')).toBe('DMCY9912');
                return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: Buffer.from('gemini-bytes').toString('base64') } }] } }] }), { status: 200 });
            });
            vi.stubGlobal('fetch', fetchMock);
            const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test', model: 'aihubmix-gemini-3-pro-image-preview' } });
            expect(result.bytes.toString('utf8')).toBe('gemini-bytes');
            expect(result.providerNote).toBe('aihubmix/gemini-3-pro-image-preview · 1:1 · 12 bytes (gemini-native)');
            expect(result.suggestedExt).toBe('.png');
        });
        it('defaults the aspect to 1:1 when ctx.aspect is falsy', async () => {
            const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
                expect(JSON.parse(init.body as string).generationConfig.imageConfig.aspectRatio).toBe('1:1');
                return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: Buffer.from('x').toString('base64') } }] } }] }), { status: 200 });
            });
            vi.stubGlobal('fetch', fetchMock);
            await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx({ aspect: undefined }), credentials: { apiKey: 'ahm-test', model: 'aihubmix-gemini-3-pro-image-preview' } });
        });
        it('defaults the prompt to a placeholder when blank/whitespace-only', async () => {
            const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
                const body = JSON.parse(init.body as string);
                expect(body.contents[0].parts[0].text).toBe('A high-quality reference image.');
                return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: Buffer.from('x').toString('base64') } }] } }] }), { status: 200 });
            });
            vi.stubGlobal('fetch', fetchMock);
            await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx({ prompt: '' }), credentials: { apiKey: 'ahm-test', model: 'aihubmix-gemini-3-pro-image-preview' } });
        });
        it('throws a truncated, tagged error on a non-OK response', async () => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response('bad request', { status: 400 })));
            await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test', model: 'aihubmix-gemini-3-pro-image-preview' } })).rejects.toThrow(/^aihubmix image \(gemini\) 400: bad request$/);
        });
        it('falls back to an empty error body when reading the non-OK response text itself fails', async () => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response('unreadable error', { status: 500 })));
            // The guarded transport buffers bytes before the provider reads its reconstructed Response.
            vi.spyOn(Response.prototype, 'text').mockRejectedValueOnce(new Error('stream closed'));
            await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test', model: 'aihubmix-gemini-3-pro-image-preview' } })).rejects.toThrow(/^aihubmix image \(gemini\) 500: $/);
        });
        it('throws when the response has no inline image data anywhere', async () => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'no image' }] } }] }), { status: 200 })));
            await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test', model: 'aihubmix-gemini-3-pro-image-preview' } })).rejects.toThrow(/had no inline image data/);
        });
        it('throws when candidates is entirely absent', async () => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })));
            await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test', model: 'aihubmix-gemini-3-pro-image-preview' } })).rejects.toThrow(/had no inline image data/);
        });
        it('decodes the snake_case inline_data field when that is what the response uses', async () => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inline_data: { data: Buffer.from('snake').toString('base64') } }] } }] }), { status: 200 })));
            const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test', model: 'aihubmix-gemini-3-pro-image-preview' } });
            expect(result.bytes.toString('utf8')).toBe('snake');
        });
        it('finds inline data in a later part when an earlier part has none', async () => {
            vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'no image here' }, { inlineData: { data: Buffer.from('later').toString('base64') } }] } }],
            }), { status: 200 })));
            const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test', model: 'aihubmix-gemini-3-pro-image-preview' } });
            expect(result.bytes.toString('utf8')).toBe('later');
        });
    });
});

describe('renderAIHubMixImage response decoding (pinned before refactor)', () => {
    const GEMINI = { apiKey: 'ahm-test', model: 'aihubmix-gemini-3-pro-image-preview' };
    function geminiParts(parts: ReadonlyArray<Record<string, unknown>>): Response {
        return new Response(JSON.stringify({ candidates: [{ content: { parts } }] }), { status: 200 });
    }
    it('prefers the camelCase inlineData over snake_case inline_data within the same part', async () => {
        const b64 = (s: string) => Buffer.from(s).toString('base64');
        vi.stubGlobal('fetch', vi.fn(async () => geminiParts([{ inlineData: { data: b64('camel') }, inline_data: { data: b64('snake') } }])));
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: GEMINI });
        expect(result.bytes.toString('utf8')).toBe('camel');
    });
    it('lets an empty-string inlineData shadow the same part\'s inline_data, so the part yields nothing (reported, not fixed)', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => geminiParts([{ inlineData: { data: '' }, inline_data: { data: Buffer.from('snake').toString('base64') } }])));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: GEMINI })).rejects.toThrow(/^aihubmix gemini image response had no inline image data: /);
    });
    it('rejects a non-string inline data value and reports the response body in the error', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => geminiParts([{ inlineData: { data: 42 } }])));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: GEMINI })).rejects.toThrow(
            'aihubmix gemini image response had no inline image data: {"candidates":[{"content":{"parts":[{"inlineData":{"data":42}}]}}]}',
        );
    });
    it('surfaces the raw JSON SyntaxError, untagged, for a non-JSON 200 Gemini body (reported, not fixed)', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>oops</html>', { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: GEMINI })).rejects.toThrow(SyntaxError);
    });
    it('falls through an empty b64_json to the url download', async () => {
        vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === 'http://203.0.113.7/y.png'
            ? new Response(Buffer.from('via-url'), { status: 200 })
            : new Response(JSON.stringify({ data: [{ b64_json: '', url: 'http://203.0.113.7/y.png' }] }), { status: 200 }))));
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } });
        expect(result.bytes.toString('utf8')).toBe('via-url');
        expect(result.providerNote).toBe('aihubmix/gpt-image-1 · 1:1 · 7 bytes');
    });
    it('throws the exact no-data[0] message when data[0] is null', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [null] }), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow(/^aihubmix response had no data\[0\]$/);
    });
    it('prints "undefined" for a missing aspect in the OpenAI-path providerNote (reported, not fixed)', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('ab').toString('base64') }] }), { status: 200 })));
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx({ aspect: undefined }), credentials: { apiKey: 'ahm-test' } });
        expect(result.providerNote).toBe('aihubmix/gpt-image-1 · undefined · 2 bytes');
    });
    it('reports the non-JSON body, truncated, in the OpenAI-path error', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!, ctx: baseCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow(/^aihubmix non-JSON response: not json$/);
    });
});

describe('renderAIHubMixTTS', () => {
    function ttsCtx(overrides: Partial<RenderContext> = {}): RenderContext {
        return baseCtx({ surface: 'audio', audioKind: 'speech', model: 'aihubmix-tts-1', wireModel: 'aihubmix-tts-1', prompt: 'hello there', ...overrides });
    }
    it('throws a clear error when no API key is configured', async () => {
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx(), credentials: {} })).rejects.toThrow(/no AIHubMix credential/);
    });
    it('posts to /audio/speech with the mapped model id and default voice', async () => {
        const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
            expect(url).toBe('https://aihubmix.com/v1/audio/speech');
            const body = JSON.parse(init.body as string);
            expect(body.model).toBe('tts-1');
            expect(body.input).toBe('hello there');
            expect(body.voice).toBe('alloy');
            expect(body.response_format).toBe('mp3');
            const headers = init.headers as Record<string, string>;
            expect(new Headers(headers).get('APP-Code')).toBe('DMCY9912');
            return new Response(Buffer.from('audio-bytes'), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx(), credentials: { apiKey: 'ahm-test' } });
        expect(result.bytes.toString('utf8')).toBe('audio-bytes');
        expect(result.providerNote).toBe('aihubmix/tts-1 · alloy · mp3 · 11 bytes');
        expect(result.suggestedExt).toBe('.mp3');
    });
    it('uses a recognized requested voice id verbatim', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            expect(JSON.parse(init.body as string).voice).toBe('nova');
            return new Response(Buffer.from('x'), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx({ voice: 'nova' }), credentials: { apiKey: 'ahm-test' } });
    });
    it('falls back to "alloy" for an unrecognized voice id', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            expect(JSON.parse(init.body as string).voice).toBe('alloy');
            return new Response(Buffer.from('x'), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx({ voice: 'not-a-real-voice' }), credentials: { apiKey: 'ahm-test' } });
    });
    it('prefers credentials.model over ctx.wireModel', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            expect(JSON.parse(init.body as string).model).toBe('my-custom-tts-deployment');
            return new Response(Buffer.from('x'), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx(), credentials: { apiKey: 'ahm-test', model: 'my-custom-tts-deployment' } });
    });
    it('defaults the prompt to "This is a test." when blank/whitespace-only', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            expect(JSON.parse(init.body as string).input).toBe('This is a test.');
            return new Response(Buffer.from('x'), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx({ prompt: '   ' }), credentials: { apiKey: 'ahm-test' } });
    });
    it('requests the wav format and returns a .wav suggestedExt when speechFormat is wav', async () => {
        const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
            expect(JSON.parse(init.body as string).response_format).toBe('wav');
            return new Response(Buffer.from('x'), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx({ speechFormat: 'wav' }), credentials: { apiKey: 'ahm-test' } });
        expect(result.suggestedExt).toBe('.wav');
    });
    it('maps opus format to a .ogg suggestedExt', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(Buffer.from('x'), { status: 200 })));
        const result = await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx({ speechFormat: 'opus' }), credentials: { apiKey: 'ahm-test' } });
        expect(result.suggestedExt).toBe('.ogg');
    });
    it('honors a caller-supplied baseUrl', async () => {
        const fetchMock = vi.fn(async (url: string) => {
            expect(url).toBe('https://custom.aihubmix.example.com/audio/speech');
            return new Response(Buffer.from('x'), { status: 200 });
        });
        vi.stubGlobal('fetch', fetchMock);
        await dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx(), credentials: { apiKey: 'ahm-test', baseUrl: 'https://custom.aihubmix.example.com' } });
    });
    it('throws a truncated, tagged error on a non-OK response', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('rate limited', { status: 429 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow(/^aihubmix speech 429: rate limited$/);
    });
    it('throws when the response has zero bytes', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(Buffer.alloc(0), { status: 200 })));
        await expect(dispatchVendorRequest({ adapter: createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'audio:speech' })!, ctx: ttsCtx(), credentials: { apiKey: 'ahm-test' } })).rejects.toThrow(/zero bytes/);
    });
});

vi.mock('@jini-ai/platform/http/guarded', async (importOriginal) => {
  const original = await importOriginal<typeof import('@jini-ai/platform/http/guarded')>();
  const { testNodeGuardedHttpPorts } = await import('../../__tests__/outbound-fixtures.js');
  return { ...original, createNodeGuardedHttpPorts: testNodeGuardedHttpPorts };
});

describe('registered AIHubMix Gemini adapter', () => {
  const baseReq = { baseUrl: 'https://aihubmix.com/v1', apiKey: 'sk-test', wireModel: 'gemini-3-pro-image-preview', prompt: 'a red bicycle', aspect: '1:1' };

  async function geminiBytes({ doFetch }: { doFetch: (url: string, init: RequestInit) => Promise<Response> }): Promise<Buffer> {
    const adapter = createBuiltinVendorAdapterRegistry().get({ providerId: 'aihubmix', routeKey: 'image' })!;
    const ctx = baseCtx({ prompt: baseReq.prompt, aspect: baseReq.aspect, wireModel: baseReq.wireModel });
    const request = adapter.buildRequest({ ctx, credentials: { apiKey: baseReq.apiKey, baseUrl: baseReq.baseUrl } });
    return (await adapter.parseResponse({ resp: await doFetch(request.url, request.init), ctx, request })).bytes;
  }

  it('posts to the Gemini-native endpoint with the x-goog-api-key + APP-Code headers and decodes inlineData', async () => {
    const doFetch = async (url: string, init: RequestInit) => {
      expect(url).toBe('https://aihubmix.com/gemini/v1beta/models/gemini-3-pro-image-preview:generateContent');
      expect(init.redirect).toBe('error');
      const headers = init.headers as Record<string, string>;
      expect(headers['x-goog-api-key']).toBe('sk-test');
      expect(headers['APP-Code']).toBe(AIHUBMIX_APP_CODE);
      const body = JSON.parse(init.body as string);
      expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'a red bicycle' }] }]);
      expect(body.generationConfig).toEqual({ responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '1:1' } });
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: Buffer.from('img-bytes').toString('base64') } }] } }] }),
        { status: 200 },
      );
    };
    const bytes = await geminiBytes({ doFetch });
    expect(bytes.toString('utf8')).toBe('img-bytes');
  });

  it('uses only the first candidate, even if a later candidate has image bytes', async () => {
    const doFetch = async () => new Response(JSON.stringify({ candidates: [
      { content: { parts: [{ text: 'no image' }] } },
      { content: { parts: [{ inlineData: { data: Buffer.from('later candidate').toString('base64') } }] } },
    ] }));
    await expect(geminiBytes({ doFetch })).rejects.toThrow(/had no inline image data/);
  });

  it('decodes the snake_case inline_data field when that is what the response uses', async () => {
    const doFetch = async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inline_data: { data: Buffer.from('x').toString('base64') } }] } }] }), { status: 200 });
    const bytes = await geminiBytes({ doFetch });
    expect(bytes.toString('utf8')).toBe('x');
  });

  it('finds inline data in a later part when an earlier part has none', async () => {
    const doFetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'no image here' }, { inlineData: { data: Buffer.from('later').toString('base64') } }] } }],
        }),
        { status: 200 },
      );
    const bytes = await geminiBytes({ doFetch });
    expect(bytes.toString('utf8')).toBe('later');
  });

  it('throws a truncated, tagged error on a non-OK response', async () => {
    const doFetch = async () => new Response('bad request', { status: 400 });
    await expect(geminiBytes({ doFetch })).rejects.toThrow(/^aihubmix image \(gemini\) 400: bad request$/);
  });

  it('falls back to an empty error body when reading the non-OK response text itself fails', async () => {
    const doFetch = async () =>
      ({ ok: false, status: 500, text: () => Promise.reject(new Error('stream closed')) }) as unknown as Response;
    await expect(geminiBytes({ doFetch })).rejects.toThrow(/^aihubmix image \(gemini\) 500: $/);
  });

  it('throws when the response has no inline image data anywhere', async () => {
    const doFetch = async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'no image' }] } }] }), { status: 200 });
    await expect(geminiBytes({ doFetch })).rejects.toThrow(/had no inline image data/);
  });

  it('throws when candidates is entirely absent', async () => {
    const doFetch = async () => new Response(JSON.stringify({}), { status: 200 });
    await expect(geminiBytes({ doFetch })).rejects.toThrow(/had no inline image data/);
  });
});
