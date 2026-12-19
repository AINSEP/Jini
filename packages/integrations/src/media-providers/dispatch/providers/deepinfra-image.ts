import { imageCount, imageMultipart, imageSize, MAX_IMAGE_RESPONSE_BYTES, readImageBatch } from '../image-batch.js';
import { buildOpenAICompatibleGenerationUrl, buildOpenAIImageEditUrl, openaiSizeFor, sniffImageExt, withRequestInit } from '../openai-compatible.js';
import { MediaProviderError, mediaTransportError } from '../provider-error.js';
import type { VendorAdapter } from '../types.js';
import { VENDOR_API_BASE_URLS } from '../../providers.js';

const IMAGE_HOSTS = new Set(['api.deepinfra.com', 'images.deepinfra.com', 'shared.deepinfra.com', 'cdn.deepinfra.com']);

function assertImageUrl(raw: string): void {
  const url = URL.parse(raw);
  // The service returns assets from these public hosts. Never forward the bearer token to them.
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || !IMAGE_HOSTS.has(url.hostname)) {
    throw new MediaProviderError('invalid_download_url', 'DeepInfra returned an unsupported image download address.');
  }
}

export function deepInfraSeed(seed: number | undefined): number | undefined {
  // Keep zero and omit an unspecified seed so the provider can choose its own.
  if (seed !== undefined && (!Number.isInteger(seed) || seed < 0 || seed > 2147483647)) {
    throw new MediaProviderError('invalid_request', 'DeepInfra seed must be an integer from 0 to 2147483647.');
  }
  return seed;
}

export function requireDeepInfraCredential({ credentials }: { credentials: { apiKey?: string } }): void {
  if (!credentials.apiKey) {
    throw new MediaProviderError('missing_credential', 'DeepInfra requires an API key. Configure the credential or set DEEPINFRA_API_KEY.');
  }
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
        const suggestedExt = sniffImageExt({ bytes });
        return { bytes, suggestedExt };
      });
    return { ...images[0]!, images, providerNote: 'deepinfra/' + ctx.wireModel };
  },
};
