/**
 * Provider: OpenAI Images API (gpt-image-2, gpt-image-1.5, dall-e-3, ...)
 * and text-to-speech via `/v1/audio/speech`. Ported near-verbatim from
 * Open Design's `apps/daemon/src/media/index.ts` `renderOpenAIImage`/
 * `renderOpenAISpeech` — see `archived provenance ledger`.
 *
 * 2026-07-21: migrated onto the generic vendor-adapter dispatch engine
 * (`vendor-adapter.ts`/`vendor-registry.ts`). External behavior is
 * unchanged (verified against `openai.test.ts`, which asserts URL/body/
 * header/error-message/providerNote shape and passes unmodified) — only
 * the internal implementation moved into two registered `VendorAdapter`s.
 * `renderOpenAISpeech`'s response (raw bytes, no envelope) is the same
 * shape `fishaudio.ts` returns, so it now shares
 * `response-parsers.ts`'s `createRawBytesParser`. `renderOpenAIImage`
 * uses the shared batch reader. Azure uses an azure-openai
 * HTTP-status tag but retains openai for JSON, data and download errors.
 * Both adapters decode b64_json verbatim rather than stripping data-URL prefixes.
 *
 * Supports both the canonical OpenAI endpoint AND Azure-hosted OpenAI
 * deployments behind the same provider slot — Azure is detected from the
 * base URL (`*.azure.com` host or a `/deployments/<name>` path segment).
 * For Azure this additionally:
 *   - appends `?api-version=...` (default 2024-02-01, unless the caller
 *     already encoded one into the base URL),
 *   - sends the `api-key` header in addition to `Authorization` (Azure
 *     accepts either; some deployments only honor `api-key`),
 *   - drops the `model` field from the body, since the deployment in the
 *     path already names the model.
 *
 * Dropped from the origin: the local Codex-CLI-subscription image
 * fallback (`codex-gpt-image-2` etc.) — an OD-specific local-CLI-login
 * integration already excluded from `providers.ts`'s catalogue, not a REST
 * credential shape any other Jini consumer could use.
 */
import {
  buildOpenAIImageUrl,
  buildOpenAISpeechUrl,
  detectAzureEndpoint,
  openaiSizeFor,
  knownImageExt,
  OPENAI_TTS_VOICES,
  withRequestInit,
} from '../openai-compatible.js';
import { createRawBytesParser } from '../response-parsers.js';
import { imageCount, imageMultipart, imageSize, MAX_IMAGE_RESPONSE_BYTES, readImageBatch } from '../image-batch.js';
import { MediaProviderError, mediaTransportError } from '../provider-error.js';
import type { ImageAssetPolicy, MediaSpeechFormat, ProviderCredentials, RenderContext, RenderResult } from '../types.js';
import { dispatchVendorRequest, requireApiKey } from '../vendor-adapter.js';
import type { VendorAdapter, VendorRequest } from '../vendor-adapter.js';
import type { VendorAdapterRegistry } from '../vendor-registry-core.js';

// Image generation can legitimately take minutes (gpt-image-2 4K renders
// especially). The guarded client owns the socket and deadline budgets,
// so a caller-configured global fetch default cannot cut a legitimately
// slow-but-succeeding generation short. Pooling belongs to the injected guarded client.
// (Formerly two equal headers/body constants combined with `Math.max`; one
// ceiling covers both since the request carries a single abort signal.)
const OPENAI_IMAGE_TIMEOUT_MS = 10 * 60 * 1000;

const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const OPENAI_DEFAULT_SPEECH_VOICE = 'alloy';

const OPENAI_IMAGE_NO_CREDENTIAL_MESSAGE = 'no OpenAI credential — configure an API key or set OPENAI_API_KEY.';
const OPENAI_SPEECH_NO_CREDENTIAL_MESSAGE = 'no OpenAI credential — configure an API key or set OPENAI_API_KEY';

type OpenAITag = 'openai' | 'azure-openai';

/** Where an OpenAI-family request goes and how it authenticates; shared by the image and speech adapters. */
interface OpenAITarget {
  readonly rawBase: string;
  readonly azure: boolean;
  readonly tag: OpenAITag;
  readonly headers: Record<string, string>;
}

/**
 * Resolves the base URL (default OpenAI endpoint), Azure detection, error tag
 * and auth headers from already-validated credentials.
 * @throws never — `requireCredential` has already rejected a missing API key.
 */
function resolveOpenAITarget({ credentials }: { credentials: ProviderCredentials }): OpenAITarget {
  const apiKey = credentials.apiKey!; // requireCredential already validated this.
  const rawBase = credentials.baseUrl || OPENAI_DEFAULT_BASE_URL;
  const azure = detectAzureEndpoint({ baseUrl: rawBase });
  const headers: Record<string, string> = {
    authorization: `Bearer ${apiKey}`,
    'content-type': 'application/json',
  };
  if (azure) {
    // Azure's canonical auth header. Some deployments accept Bearer too,
    // but api-key is what their docs document, so both are sent. OpenAI
    // ignores unknown headers, so this is harmless on the standard
    // endpoint too.
    headers['api-key'] = apiKey;
  }
  return { rawBase, azure, tag: azure ? 'azure-openai' : 'openai', headers };
}

/**
 * Splits the caller's `voice` into a concrete OpenAI voice id or free-form
 * speaking-style instructions. A blank voice falls through to the default
 * voice with empty instructions (no voice id is the empty string).
 */
function resolveSpeechVoice({ voice }: { voice: string | undefined }): { voiceId: string; instructions: string } {
  const requestedVoice = voice?.trim() || '';
  if (OPENAI_TTS_VOICES.has(requestedVoice)) return { voiceId: requestedVoice, instructions: '' };
  // gpt-4o-mini-tts accepts free-form speaking-style instructions. If
  // the caller passed prose rather than a concrete voice id, preserve
  // it here instead of surfacing a provider error.
  return { voiceId: OPENAI_DEFAULT_SPEECH_VOICE, instructions: requestedVoice };
}

interface OpenAIImageMeta {
  readonly tag: OpenAITag;
  readonly wireModel: string;
  readonly count: number;
}

function openAIImageFields(ctx: RenderContext, azure: boolean): Record<string, unknown> {
  const n = imageCount(ctx.count);
  // DALL-E 3 only accepts one image per request, including for aliased deployments.
  if (ctx.model === 'dall-e-3' && n !== 1) {
    throw new MediaProviderError('invalid_request', 'OpenAI DALL-E 3 supports one image per request.');
  }
  const fields: Record<string, unknown> = {
    prompt: ctx.prompt || 'A high-quality reference image.',
    n,
    size: imageSize(ctx.size, openaiSizeFor({ model: ctx.model }, { aspect: ctx.aspect })),
    // gpt-image-* accepts quality 'high' | 'medium' | 'low'.
    quality: 'medium',
  };
  // For non-Azure calls, include `model` in the body. Azure infers it from
  // the deployment in the path so omitting it keeps payloads compatible
  // across both flavors. The wire-name (post-alias) goes on the body so a
  // host's model-aliasing layer, if any, reaches the API.
  if (!azure) fields.model = ctx.wireModel;
  // Capability branches key off the CATALOG id (not the wire alias) so a
  // host that aliased `dall-e-3` to a custom Azure/proxy deployment still
  // gets the DALL-E-specific quality + response_format flags.
  if (ctx.model.startsWith('dall-e-')) {
    fields.response_format = 'b64_json';
    fields.quality = ctx.model === 'dall-e-3' ? 'hd' : 'standard';
  }
  return fields;
}

function assetOriginCheck(allowed: readonly string[] | undefined): ((url: string) => void) | undefined {
  if (allowed === undefined) return undefined;
  const origins = new Set(allowed.map((entry) => new URL(entry).origin));
  return (url) => {
    const origin = URL.parse(url)?.origin ?? 'unparseable';
    if (origins.has(origin)) return;
    throw new MediaProviderError('download_failed', 'openai returned an image address outside the allowed origins: ' + origin);
  };
}

function verifiedImageExt(bytes: Buffer, { requireKnownImageBytes }: ImageAssetPolicy): string {
  const ext = knownImageExt(bytes);
  if (ext) return ext;
  if (requireKnownImageBytes) throw new MediaProviderError('invalid_response', 'openai returned an unsupported image format.');
  return '.png';
}

const openAIImageAdapter: VendorAdapter<OpenAIImageMeta> = {
  transportError: (cause, ctx) => mediaTransportError('OpenAI image', cause, ctx.signal),
  requireCredential({ credentials }) {
    if (!credentials.apiKey) throw new MediaProviderError('missing_credential', OPENAI_IMAGE_NO_CREDENTIAL_MESSAGE);
  },

  buildRequest({ ctx, credentials }) {
    const { rawBase, azure, tag, headers } = resolveOpenAITarget({ credentials });
    const fields = openAIImageFields(ctx, azure);
    const reference = ctx.imageRefs[0] ?? ctx.imageRef;
    // DALL-E 3 has no edits endpoint. Preserve its existing text generation.
    const edit = reference !== null && ctx.model !== 'dall-e-3';
    const url = buildOpenAIImageUrl({ baseUrl: rawBase, isAzure: azure }, { edit });
    return {
      url,
      init: withRequestInit(ctx, {
        method: 'POST',
        headers,
        ...(edit ? {} : { body: JSON.stringify(fields) }),
        signal: AbortSignal.timeout(OPENAI_IMAGE_TIMEOUT_MS),
      }),
      ...(edit ? { multipart: imageMultipart(fields, reference.dataUrl) } : {}),
      maxResponseBytes: MAX_IMAGE_RESPONSE_BYTES,
      meta: { tag, wireModel: ctx.wireModel, count: Number(fields.n) },
    };
  },

  async parseResponse({ resp, ctx, request }) {
    const { count, tag, wireModel } = request.meta;
    const images = (await readImageBatch({ resp, ctx, count, provider: 'openai', statusTag: tag }, assetOriginCheck(ctx.imageAssetOrigins)))
      .map((bytes) => ({ bytes, suggestedExt: verifiedImageExt(bytes, ctx) }));
    const { bytes, suggestedExt } = images[0]!;
    return { bytes, suggestedExt, images, providerNote: [tag + '/' + wireModel, ctx.aspect, bytes.length + ' bytes'].join(' · ') };
  },
};

export async function renderOpenAIImage({ ctx, credentials }: { ctx: RenderContext; credentials: ProviderCredentials }): Promise<RenderResult> {
  return dispatchVendorRequest({ adapter: openAIImageAdapter, ctx, credentials });
}

interface OpenAISpeechMeta {
  readonly tag: OpenAITag;
  readonly wireModel: string;
  readonly voiceId: string;
  readonly format: MediaSpeechFormat;
  readonly instructions: string;
}

const openAISpeechAdapter: VendorAdapter<OpenAISpeechMeta> = {
  requireCredential: requireApiKey({ message: OPENAI_SPEECH_NO_CREDENTIAL_MESSAGE }),

  buildRequest({ ctx, credentials }: { ctx: RenderContext; credentials: ProviderCredentials }): VendorRequest<OpenAISpeechMeta> {
    const { rawBase, azure, tag, headers } = resolveOpenAITarget({ credentials });
    const url = buildOpenAISpeechUrl({ baseUrl: rawBase, isAzure: azure });
    const format = ctx.speechFormat;
    const text = ctx.prompt?.trim() || 'This is a test.';
    const { voiceId, instructions } = resolveSpeechVoice({ voice: ctx.voice });

    const body: Record<string, unknown> = {
      input: text,
      voice: voiceId,
      response_format: format,
    };
    if (!azure) {
      body.model = ctx.wireModel;
    }
    if (instructions && ctx.model === 'gpt-4o-mini-tts') {
      body.instructions = instructions;
    }

    return {
      url,
      init: withRequestInit(ctx, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }),
      meta: { tag, wireModel: ctx.wireModel, voiceId, format, instructions },
    };
  },

  parseResponse: createRawBytesParser<OpenAISpeechMeta>({
    errorTag: ({ meta }) => `${meta.tag} speech`,
    // Deliberately not azure-tag-aware — matches the origin exactly (see
    // this module's doc comment).
    zeroBytesMessage: 'openai speech returned zero bytes',
    note: ({ bytes, meta }) => {
      const noteBits = [`${meta.tag}/${meta.wireModel}`, meta.voiceId, meta.format, `${bytes.length} bytes`];
      if (meta.instructions) noteBits.splice(2, 0, 'styled');
      return noteBits.join(' · ');
    },
    suggestedExt: ({ meta }) => (meta.format === 'opus' ? '.ogg' : `.${meta.format}`),
  }),
};

export async function renderOpenAISpeech({ ctx, credentials }: { ctx: RenderContext; credentials: ProviderCredentials }): Promise<RenderResult> {
  return dispatchVendorRequest({ adapter: openAISpeechAdapter, ctx, credentials });
}

/** Explicit composition: importing a renderer never changes another module's registry. */
export function registerVendorAdapters(
  { registry }: { registry: Pick<VendorAdapterRegistry, 'register'> },
  _optional: Record<string, never> = {},
): void {
  registry.register({ providerId: 'openai', routeKey: 'image', adapter: openAIImageAdapter });
  registry.register({ providerId: 'openai', routeKey: 'audio:speech', adapter: openAISpeechAdapter });
}
