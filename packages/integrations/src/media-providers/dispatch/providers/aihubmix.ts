/** AIHubMix image and speech adapters. Gemini models use one native request;
 * the response decoder deliberately reads only the first candidate and prefers camelCase inline data.
 */
import { buildOpenAIImageUrl, buildOpenAISpeechUrl, openaiSizeFor, OPENAI_TTS_VOICES, resolveSpeechFormat, truncate, jsonPostInit, withRequestInit } from '../openai-compatible.js';
import { createRawBytesParser } from '../response-parsers.js';
import { assertAndFetchExternalAsset } from '../ssrf-guard.js';
import type { MediaSpeechFormat, ProviderCredentials, RenderContext, RenderResult } from '../types.js';
import { requireApiKey } from '../vendor-adapter.js';
import type { VendorAdapter, VendorRequest } from '../vendor-adapter.js';
import { aihubmixAppCodeHeader, aihubmixGeminiImageUrl, aihubmixHeaders, AIHUBMIX_DEFAULT_BASE_URL, aihubmixWireModel, classifyAIHubMixModel } from './aihubmix-shared.js';

const DEFAULT_IMAGE_PROMPT = 'A high-quality reference image.';
const NO_CREDENTIAL_MESSAGE = 'no AIHubMix credential — configure an API key or set AIHUBMIX_API_KEY.';

type AIHubMixImageMeta = { readonly kind: 'gemini'; readonly wireModel: string; readonly aspect: string } | { readonly kind: 'openai'; readonly wireModel: string };

export const aihubmixImageAdapter: VendorAdapter<AIHubMixImageMeta> = {
  requireCredential: requireApiKey({ message: NO_CREDENTIAL_MESSAGE }),

  buildRequest({ ctx, credentials }: { ctx: RenderContext; credentials: ProviderCredentials }): VendorRequest<AIHubMixImageMeta> {
    const apiKey = credentials.apiKey!; // requireCredential already validated this.
    const baseUrl = credentials.baseUrl || AIHUBMIX_DEFAULT_BASE_URL;
    const wireModel = aihubmixWireModel({ catalogId: credentials.model || ctx.wireModel });

    if (classifyAIHubMixModel({ model: wireModel }) === 'gemini') {
      const aspect = ctx.aspect || '1:1';
      return {
        url: aihubmixGeminiImageUrl({ baseUrl, wireModel }),
        init: withRequestInit(ctx, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': apiKey,
            ...aihubmixAppCodeHeader(),
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: ctx.prompt || DEFAULT_IMAGE_PROMPT }] }],
            generationConfig: {
              responseModalities: ['TEXT', 'IMAGE'],
              imageConfig: { aspectRatio: aspect },
            },
          }),
        }),
        meta: { kind: 'gemini', wireModel, aspect },
      };
    }

    const body: Record<string, unknown> = {
      model: wireModel,
      prompt: ctx.prompt || DEFAULT_IMAGE_PROMPT,
      n: 1,
      size: openaiSizeFor({ model: wireModel }, { aspect: ctx.aspect }),
    };
    if (wireModel.startsWith('dall-e-')) {
      body.response_format = 'b64_json';
      body.quality = wireModel === 'dall-e-3' ? 'hd' : 'standard';
    } else {
      body.quality = 'high';
    }

    return {
      url: buildOpenAIImageUrl({ baseUrl, isAzure: false }),
      init: jsonPostInit({ ctx, body }, { headers: aihubmixHeaders({ apiKey }) }),
      meta: { kind: 'openai', wireModel },
    };
  },

  async parseResponse({ resp, ctx, request }: { resp: Response; ctx: RenderContext; request: VendorRequest<AIHubMixImageMeta> }): Promise<RenderResult> {
    const { meta } = request;
    return meta.kind === 'gemini' ? parseGeminiImageResponse({ resp, meta }) : parseOpenAIImageResponse({ resp, ctx, meta });
  },
};

type GeminiPart = { inlineData?: { data?: unknown }; inline_data?: { data?: unknown } };

/** First non-empty base64 string across the parts; camelCase `inlineData` wins over `inline_data` within one part. */
function firstInlineImageData(parts: ReadonlyArray<GeminiPart>): string | undefined {
  return parts.map((p) => p.inlineData?.data ?? p.inline_data?.data).find((d): d is string => typeof d === 'string' && d.length > 0);
}

async function parseGeminiImageResponse({ resp, meta }: { resp: Response; meta: Extract<AIHubMixImageMeta, { kind: 'gemini' }> }): Promise<RenderResult> {
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`aihubmix image (gemini) ${resp.status}: ${text.slice(0, 240)}`);
  }
  const data = (await resp.json()) as { candidates?: ReadonlyArray<{ content?: { parts?: ReadonlyArray<GeminiPart> } }> };
  const b64 = firstInlineImageData(data.candidates?.[0]?.content?.parts ?? []);
  if (!b64) {
    throw new Error(`aihubmix gemini image response had no inline image data: ${JSON.stringify(data).slice(0, 200)}`);
  }
  const bytes = Buffer.from(b64, 'base64');
  return {
    bytes,
    providerNote: `aihubmix/${meta.wireModel} · ${meta.aspect} · ${bytes.length} bytes (gemini-native)`,
    suggestedExt: '.png',
  };
}

async function parseOpenAIImageResponse({ resp, ctx, meta }: { resp: Response; ctx: RenderContext; meta: AIHubMixImageMeta }): Promise<RenderResult> {
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`aihubmix ${resp.status}: ${truncate({ s: text, n: 240 })}`);
  }
  let data: { data?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`aihubmix non-JSON response: ${truncate({ s: text, n: 200 })}`);
  }
  const entry = Array.isArray(data.data) ? (data.data[0] as { b64_json?: string; url?: string } | undefined) : undefined;
  if (!entry) throw new Error('aihubmix response had no data[0]');
  const bytes = await openAIEntryBytes({ entry, ctx });
  return {
    bytes,
    providerNote: `aihubmix/${meta.wireModel} · ${ctx.aspect} · ${bytes.length} bytes`,
    suggestedExt: '.png',
  };
}

/** Inline `b64_json` first; otherwise the `url`, downloaded through the SSRF guard (it is attacker-controllable). */
async function openAIEntryBytes({ entry, ctx }: { entry: { b64_json?: string; url?: string }; ctx: RenderContext }): Promise<Buffer> {
  if (entry.b64_json) return Buffer.from(entry.b64_json, 'base64');
  if (!entry.url) throw new Error('aihubmix response had neither b64_json nor url');
  const imgResp = await assertAndFetchExternalAsset({ url: entry.url }, { ...ctx, init: withRequestInit(ctx) });
  if (!imgResp.ok) throw new Error(`aihubmix image fetch ${imgResp.status}`);
  return Buffer.from(await imgResp.arrayBuffer());
}

interface AIHubMixTTSMeta {
  readonly wireModel: string;
  readonly voice: string;
  readonly format: MediaSpeechFormat;
}

export const aihubmixTTSAdapter: VendorAdapter<AIHubMixTTSMeta> = {
  requireCredential: requireApiKey({ message: NO_CREDENTIAL_MESSAGE }),

  buildRequest({ ctx, credentials }: { ctx: RenderContext; credentials: ProviderCredentials }): VendorRequest<AIHubMixTTSMeta> {
    const apiKey = credentials.apiKey!; // requireCredential already validated this.
    const baseUrl = credentials.baseUrl || AIHUBMIX_DEFAULT_BASE_URL;
    const wireModel = aihubmixWireModel({ catalogId: credentials.model || ctx.wireModel });
    const format = resolveSpeechFormat({ requested: ctx.speechFormat });
    const text = (ctx.prompt && ctx.prompt.trim()) || 'This is a test.';
    const requestedVoice = (ctx.voice && ctx.voice.trim()) || '';
    const voice = requestedVoice && OPENAI_TTS_VOICES.has(requestedVoice) ? requestedVoice : 'alloy';

    return {
      url: buildOpenAISpeechUrl({ baseUrl, isAzure: false }),
      init: jsonPostInit({ ctx, body: { model: wireModel, input: text, voice, response_format: format } }, { headers: aihubmixHeaders({ apiKey }) }),
      meta: { wireModel, voice, format },
    };
  },

  parseResponse: createRawBytesParser<AIHubMixTTSMeta>({
    errorTag: 'aihubmix speech',
    zeroBytesMessage: 'aihubmix speech returned zero bytes',
    note: ({ bytes, meta }) => `aihubmix/${meta.wireModel} · ${meta.voice} · ${meta.format} · ${bytes.length} bytes`,
    suggestedExt: ({ bytes: _bytes, meta }) => (meta.format === 'opus' ? '.ogg' : `.${meta.format}`),
  }),
};
