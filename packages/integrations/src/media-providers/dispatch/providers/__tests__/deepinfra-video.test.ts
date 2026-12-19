import { expect, it, vi } from 'vitest';
import type { HttpRequest } from '@jini-ai/core/primitives';
import type { PinnedHttpTransport } from '@jini-ai/core/contracts/runtime';
import { createHttpClient } from '@jini-ai/platform/http/guarded';
import { createMediaDispatchEngine } from '../../engine.js';
import { nodeMediaGuardedFetch } from '../../node.js';
import { createBuiltinVendorAdapterRegistry } from '../../vendor-registry.js';

const model = 'PrunaAI/p-video';
const required = { surface: 'video', model } as const;
const endpoint = 'https://api.deepinfra.com/v1/openai/videos';
const id = 'video-job_42';
const mp4 = Buffer.from('00000018667479706d703432', 'hex');

function job(status: string, jobId = id, progress?: number) {
  return { status: 200, headers: {}, bodyText: JSON.stringify({ id: jobId, status, progress }) };
}

function fixture(maxBytes = 200 * 1024 * 1024) {
  const close = vi.fn();
  const requestPinned = vi.fn<PinnedHttpTransport['requestPinned']>().mockResolvedValue(job('completed'));
  const openPinned = vi.fn<NonNullable<PinnedHttpTransport['openPinned']>>().mockResolvedValue({
    status: 200, headers: {}, close, body: (async function* () { yield mp4.subarray(0, 6); yield mp4.subarray(6); })(),
  });
  const httpClient = createHttpClient({
    transport: { requestPinned, openPinned },
    dns: { resolve: async () => ['93.184.216.34'] },
    clock: { nowMs: Date.now, timeoutSignal: ({ timeoutMs }) => AbortSignal.timeout(timeoutMs) },
    userAgent: 'MediaTest',
    policy: {
      allowedSchemes: ['https'], denyPrivateAddresses: true, devHostAllowlist: [],
      connectTimeoutMs: 10_000, maxRedirects: 2, maxResponseBytes: maxBytes, maxDecompressedBytes: maxBytes,
    },
  });
  const engine = createMediaDispatchEngine({
    registry: createBuiltinVendorAdapterRegistry(), httpClient, guardedFetch: nodeMediaGuardedFetch,
  }, { credentials: { deepinfra: { apiKey: 'secret' } } });
  return { engine, requestPinned, openPinned, close };
}

function wire(request: HttpRequest) {
  return { url: request.url, method: request.method, auth: new Headers(request.headers).get('authorization'), max: request.maxResponseBytes };
}

it('submits once, polls the exact ID, reports progress and streams authenticated content', async () => {
  const { engine, requestPinned, openPinned, close } = fixture();
  requestPinned.mockResolvedValueOnce(job('queued', id, 24.7));
  const progress: string[] = [];
  const image = 'data:image/png;base64,YQ==';
  const result = await engine.generate(required, {
    prompt: 'A kite rises', length: 7, size: '1080p', aspect: '3:2', seed: 0,
    imageRef: { dataUrl: image }, onProgress: (message) => progress.push(message),
  });
  expect(requestPinned.mock.calls.map(([{ request }]) => wire(request))).toEqual([
    { url: endpoint, method: 'POST', auth: 'Bearer secret', max: 65536 },
    { url: endpoint + '/' + id, method: 'GET', auth: 'Bearer secret', max: 65536 },
  ]);
  expect(JSON.parse(requestPinned.mock.calls[0]![0].request.body as string)).toEqual({
    model, prompt: 'A kite rises', seconds: '7', size: '1080p', aspect_ratio: '3:2', seed: 0, image_url: image,
  });
  expect(openPinned.mock.calls.map(([{ request }]) => wire(request))).toEqual([
    { url: endpoint + '/' + id + '/content', method: 'GET', auth: 'Bearer secret', max: 200 * 1024 * 1024 },
  ]);
  expect(close).toHaveBeenCalledTimes(1);
  expect(progress).toEqual(['Submitting video job…', 'Queued · 24%', 'Downloading generated video…']);
  expect(result).toMatchObject({ bytes: mp4, jobId: id, suggestedExt: '.mp4', warnings: [] });
}, 15_000);

it('rejects a poll result with a different ID and never retries or downloads', async () => {
  const { engine, requestPinned, openPinned } = fixture();
  requestPinned.mockResolvedValueOnce(job('running')).mockResolvedValueOnce(job('succeeded', 'other'));
  await expect(engine.generate(required)).rejects.toMatchObject({
    code: 'job_mismatch', jobId: id, message: 'DeepInfra returned a different video job ID while polling. Provider job ' + id + '. Check provider history before submitting again.',
  });
  expect(requestPinned).toHaveBeenCalledTimes(2);
  expect(openPinned).not.toHaveBeenCalled();
}, 15_000);

it('cancels local polling and reports the paid job ID without another request', async () => {
  const { engine, requestPinned, openPinned } = fixture();
  requestPinned.mockResolvedValueOnce(job('pending'));
  const stop = new AbortController();
  await expect(engine.generate(required, {
    signal: stop.signal,
    onProgress(message) { if (message === 'Queued…') stop.abort(); },
  })).rejects.toMatchObject({
    code: 'cancelled', jobId: id, message: 'DeepInfra video request was cancelled. Provider job ' + id + '. Check provider history before submitting again.',
  });
  expect(requestPinned).toHaveBeenCalledTimes(1);
  expect(openPinned).not.toHaveBeenCalled();
});

it('rejects a malformed job ID before polling or downloading', async () => {
  const { engine, requestPinned, openPinned } = fixture();
  requestPinned.mockResolvedValueOnce(job('succeeded', '../untrusted'));
  await expect(engine.generate(required)).rejects.toMatchObject({
    code: 'invalid_job', message: 'DeepInfra returned an invalid video job ID.',
  });
  expect(requestPinned).toHaveBeenCalledTimes(1);
  expect(openPinned).not.toHaveBeenCalled();
});

it('reports terminal provider failure with the exact job ID without retrying', async () => {
  const { engine, requestPinned, openPinned } = fixture();
  requestPinned.mockResolvedValueOnce(job('failed'));
  await expect(engine.generate(required)).rejects.toMatchObject({
    code: 'job_failed', jobId: id,
    message: 'DeepInfra video generation ended with status failed. Provider job ' + id + '. Check provider history before submitting again.',
  });
  expect(requestPinned).toHaveBeenCalledTimes(1);
  expect(openPinned).not.toHaveBeenCalled();
});

it('refuses to follow a content redirect even when the client otherwise allows redirects', async () => {
  const { engine, requestPinned, openPinned, close } = fixture();
  openPinned.mockResolvedValueOnce({
    status: 302, headers: { location: 'https://another.example/video' }, close,
    body: (async function* () { throw new Error('Redirect body must not be consumed.'); })(),
  });
  await expect(engine.generate(required)).rejects.toMatchObject({
    jobId: id, message: expect.stringContaining('redirect response refused'),
  });
  expect(requestPinned).toHaveBeenCalledTimes(1);
  expect(openPinned).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

it('enforces the host byte ceiling and closes the oversized content stream', async () => {
  const { engine, requestPinned, openPinned, close } = fixture(128);
  openPinned.mockResolvedValueOnce({
    status: 200, headers: {}, close,
    body: (async function* () { yield Buffer.alloc(64); yield Buffer.alloc(65); })(),
  });
  await expect(engine.generate(required)).rejects.toMatchObject({
    jobId: id, message: expect.stringContaining('Response exceeded the size limit.'),
  });
  expect(requestPinned).toHaveBeenCalledTimes(1);
  expect(openPinned).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});
