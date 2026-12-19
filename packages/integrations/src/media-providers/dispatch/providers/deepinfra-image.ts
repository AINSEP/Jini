import { imageCount, imageMultipart, imageSize, MAX_IMAGE_RESPONSE_BYTES, readImageBatch } from '../image-batch.js';
import { buildOpenAICompatibleGenerationUrl, buildOpenAIImageEditUrl, openaiSizeFor, knownImageExt, withRequestInit } from '../openai-compatible.js';
import { MediaProviderError, mediaTransportError } from '../provider-error.js';
import type { VendorAdapter } from '../types.js';
import { deepInfraSeed, requireDeepInfraCredential } from './deepinfra-shared.js';
import { VENDOR_API_BASE_URLS } from '../../providers.js';

const IMAGE_HOSTS: readonly string[] = ['api.deepinfra.com', 'images.deepinfra.com', 'shared.deepinfra.com', 'cdn.deepinfra.com'];

function assertImageUrl(raw: string): void {
  const url = URL.parse(raw);
  // The service returns assets from these public hosts. Never forward the bearer token to them.
  if (!url || !isApprovedImageOrigin(url)) {
    throw new MediaProviderError('invalid_download_url', 'DeepInfra returned an unsupported image download address.');
  }
}

function isApprovedImageOrigin(url: URL): boolean {
  const secureDefaultPort = url.protocol === 'https:' && !url.port;
  const unsignedAddress = !url.username && !url.password;
  return secureDefaultPort && unsignedAddress && IMAGE_HOSTS.includes(url.hostname);
}

export const deepInfraImageAdapter: VendorAdapter<{ count: number }> = {
  requireCredential: requireDeepInfraCredential,
  transportError: (cause, ctx) => mediaTransportError('DeepInfra image', cause, ctx.signal),
  buildRequest({ ctx, credentials }) {
    const count = imageCount(ctx.count);
    const reference = ctx.imageRefs[0] ?? ctx.imageRef;
    const fields = {
      model: ctx.wireModel,
      prompt: ctx.prompt,
      size: imageSize(ctx.size, openaiSizeFor({ model: 'gpt-image-1' }, { aspect: ctx.aspect })),
      n: count,
      seed: deepInfraSeed(ctx.seed),
      response_format: 'b64_json',
    };
    const baseUrl = credentials.baseUrl || VENDOR_API_BASE_URLS.deepinfra;
    const authorization = 'Bearer ' + credentials.apiKey;
    // The native edits route sits under /v1 even though generations use /v1/openai.
    return reference ? {
      url: buildOpenAIImageEditUrl({ baseUrl: baseUrl.replace(/\/openai\/?$/u, '') }),
      init: withRequestInit(ctx, { method: 'POST', headers: { authorization } }),
      multipart: imageMultipart(fields, reference.dataUrl),
      maxResponseBytes: MAX_IMAGE_RESPONSE_BYTES,
      meta: { count },
    } : {
      url: buildOpenAICompatibleGenerationUrl({ baseUrl, endpoint: 'images' }),
      init: withRequestInit(ctx, {
        method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(fields),
      }),
      maxResponseBytes: MAX_IMAGE_RESPONSE_BYTES,
      meta: { count },
    };
  },
  async parseResponse({ resp, ctx, request }) {
    const images = (await readImageBatch({ resp, ctx, count: request.meta.count, provider: 'DeepInfra' }, assertImageUrl))
      .map((bytes) => {
        const suggestedExt = knownImageExt(bytes);
        // Unknown vendor bytes must never be mislabeled as a generated PNG.
        if (!suggestedExt) throw new MediaProviderError('invalid_response', 'DeepInfra returned an unsupported image format.');
        return { bytes, suggestedExt };
      });
    return { ...images[0]!, images, providerNote: 'deepinfra/' + ctx.wireModel };
  },
};
