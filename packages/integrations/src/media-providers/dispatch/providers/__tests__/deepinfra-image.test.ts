import { expect, it, vi } from 'vitest';
import type { HttpClientPort } from '@jini-ai/core/primitives';
import { createMediaDispatchEngine } from '../../engine.js';
import { nodeMediaGuardedFetch } from '../../node.js';
import { createBuiltinVendorAdapterRegistry } from '../../vendor-registry.js';

const model = 'black-forest-labs/FLUX-2-pro';
const png = Buffer.from('89504e470d0a1a0a01020304', 'hex');

function setup(send: HttpClientPort['send']) {
  return createMediaDispatchEngine({
    registry: createBuiltinVendorAdapterRegistry(), httpClient: { send }, guardedFetch: nodeMediaGuardedFetch,
  }, { credentials: { deepinfra: { apiKey: 'secret' } } });
}

function json(body: unknown) {
  return { status: 200, headers: {}, bodyText: JSON.stringify(body) };
}

it('routes seeded multi-image generation through the built-in DeepInfra adapter', async () => {
  const send = vi.fn<HttpClientPort['send']>().mockResolvedValue(json({ data: [
    { b64_json: png.toString('base64') }, { b64_json: Buffer.concat([png, Buffer.from([1])]).toString('base64') },
  ] }));
  const result = await setup(send).generate({ surface: 'image', model }, { prompt: 'A hill', size: '1536x1024', count: 2, seed: 0 });
  const [call, options] = send.mock.calls[0]!;
  expect(call.request.url).toBe('https://api.deepinfra.com/v1/openai/images/generations');
  expect(options?.redirect).toBe('error');
  expect(call.request.headers.authorization).toBe('Bearer secret');
  expect(JSON.parse(call.request.body as string)).toEqual({ model, prompt: 'A hill', size: '1536x1024', n: 2, seed: 0, response_format: 'b64_json' });
  expect(result.images?.map((image) => image.bytes)).toEqual([png, Buffer.concat([png, Buffer.from([1])])]);
  expect(result.bytes).toEqual(png);
  expect(send).toHaveBeenCalledTimes(1);
});

it('sends seeded multipart edits to the native endpoint and downloads without auth using a strict cap', async () => {
  const url = 'https://cdn.deepinfra.com/image.png';
  const send = vi.fn<HttpClientPort['send']>()
    .mockResolvedValueOnce(json({ data: [{ url }] }))
    .mockResolvedValueOnce({ status: 200, headers: {}, bodyText: '', bodyBytes: png });
  const result = await setup(send).generate({ surface: 'image', model }, {
    seed: 12, imageRef: { dataUrl: 'data:image/png;base64,' + png.toString('base64') },
  });
  const [submit, download] = send.mock.calls;
  expect(submit?.[0].request.url).toBe('https://api.deepinfra.com/v1/images/edits');
  const request = submit![0].request;
  const form = await new Response(new Uint8Array(request.body as Uint8Array), { headers: request.headers }).formData();
  expect(form.get('seed')).toBe('12');
  expect(Buffer.from(await (form.get('image') as File).arrayBuffer())).toEqual(png);
  expect(download?.[0].request).toMatchObject({ url, method: 'GET', headers: {}, maxResponseBytes: 16 * 1024 * 1024 });
  expect(download?.[0].request.headers).toEqual({});
  expect(download?.[1]).toEqual({ redirect: 'error' });
  expect(result.images).toEqual([{ bytes: png, suggestedExt: '.png' }]);
});

it('rejects a foreign download host before fetching it', async () => {
  const send = vi.fn<HttpClientPort['send']>().mockResolvedValue(json({ data: [{ url: 'https://example.com/render.png' }] }));
  await expect(setup(send).generate({ surface: 'image', model })).rejects.toMatchObject({
    code: 'invalid_download_url', message: 'DeepInfra returned an unsupported image download address.',
  });
  expect(send).toHaveBeenCalledTimes(1);
});

it('rejects download bytes above the cap even if an injected transport returns them', async () => {
  const send = vi.fn<HttpClientPort['send']>()
    .mockResolvedValueOnce(json({ data: [{ url: 'https://images.deepinfra.com/large.png' }] }))
    .mockResolvedValueOnce({ status: 200, headers: {}, bodyText: '', bodyBytes: Buffer.alloc(16 * 1024 * 1024 + 1) });
  await expect(setup(send).generate({ surface: 'image', model })).rejects.toMatchObject({
    code: 'size_limit', message: 'DeepInfra image download exceeded the size limit.',
  });
  expect(send).toHaveBeenCalledTimes(2);
});

it('rejects unrecognized image bytes instead of labelling them PNG', async () => {
  const send = vi.fn<HttpClientPort['send']>().mockResolvedValue(json({ data: [{ b64_json: Buffer.from('not an image').toString('base64') }] }));
  await expect(setup(send).generate({ surface: 'image', model })).rejects.toMatchObject({
    code: 'invalid_response', message: 'DeepInfra returned an unsupported image format.',
  });
  expect(send).toHaveBeenCalledTimes(1);
});
