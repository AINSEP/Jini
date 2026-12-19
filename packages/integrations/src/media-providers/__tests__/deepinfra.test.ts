import { expect, it, vi } from 'vitest';
import type { HttpClientPort } from '@jini-ai/core/primitives';
import { createDeepInfraMediaProviderContribution } from '../deepinfra.js';
import { createMediaDispatchEngine } from '../dispatch/engine.js';
import { createMediaProviderRegistry } from '../dispatch/media-provider-registry.js';
import { nodeMediaGuardedFetch } from '../dispatch/node.js';
import type { MediaStreamingHttpClient } from '../dispatch/outbound.js';

const png = Buffer.from('89504e470d0a1a0a01020304', 'hex');
const mp4 = Buffer.from('00000018667479706d703432', 'hex');
const baseUrl = 'https://api.deepinfra.com/v1/openai';

function json(body: unknown) {
  return { status: 200, headers: {}, bodyText: JSON.stringify(body) };
}

it('dispatches both media routes in a host registry composed from the DeepInfra subpath alone', async () => {
  const registry = createMediaProviderRegistry({}, { contributions: [createDeepInfraMediaProviderContribution()] });
  const imageModel = 'Qwen/Qwen-Image-3.0-Pro';
  const videoModel = 'PrunaAI/p-video';
  expect(registry.listProviders().map(({ id }) => id)).toEqual(['deepinfra']);
  expect(registry.modelsForSurface({ surface: 'image' }).map(({ id }) => id)).toEqual(['black-forest-labs/FLUX-2-pro', imageModel]);
  expect(registry.modelsForSurface({ surface: 'video' }).map(({ id }) => id)).toEqual([videoModel]);

  const send = vi.fn<HttpClientPort['send']>()
    .mockResolvedValueOnce(json({ data: [{ b64_json: png.toString('base64') }] }))
    .mockResolvedValueOnce(json({ id: 'job_42', status: 'completed' }));
  const httpClient: MediaStreamingHttpClient = {
    send,
    withBody({ request, consume }, options) {
      expect(request.url).toBe(baseUrl + '/videos/job_42/content');
      expect(request.headers).toEqual({ authorization: 'Bearer host-key' });
      expect(options).toEqual({ redirect: 'error' });
      return consume({ status: 200, body: (async function* () { yield mp4; })() });
    },
  };
  const engine = createMediaDispatchEngine({ registry, httpClient, guardedFetch: nodeMediaGuardedFetch }, {
    catalog: registry, credentials: { deepinfra: { apiKey: 'host-key' } },
  });

  const image = await engine.generate({ surface: 'image', model: imageModel }, { prompt: 'A sparrow', seed: 7 });
  expect(image).toMatchObject({ providerId: 'deepinfra', bytes: png, suggestedExt: '.png', usedStubFallback: false });

  const video = await engine.generate({ surface: 'video', model: videoModel }, { prompt: 'A sparrow takes flight' });
  expect(video).toMatchObject({ providerId: 'deepinfra', bytes: mp4, suggestedExt: '.mp4', jobId: 'job_42', usedStubFallback: false });

  expect(send.mock.calls.map(([input]) => input.request.url)).toEqual([
    baseUrl + '/images/generations',
    baseUrl + '/videos',
  ]);
});
