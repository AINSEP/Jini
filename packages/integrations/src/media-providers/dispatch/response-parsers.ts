import { sanitizeUntrustedText } from "@jini-ai/core/text";
/**
 * Reusable `VendorResponseParser` factories for the two response shapes
 * that genuinely repeat, byte-for-byte, across multiple already-ported
 * vendors (verified by reading their real bodies — see `archived provenance ledger`'s
 * 2026-07-21 dispatch-engine-generalization section, not assumed from
 * their doc comments alone):
 *
 * - `createRawBytesParser` — "POST JSON, get raw audio/image bytes back
 *   directly (no envelope)" — used today by `providers/fishaudio.ts`'s
 *   `renderFishAudioTTS` and `providers/openai.ts`'s `renderOpenAISpeech`.
 *   xAI TTS (`grok.ts`'s `renderXAITTS`) and ElevenLabs's two renderers
 *   have the identical shape and are natural future migrations onto this
 *   same parser, not yet done this pass (see archived provenance ledger for why).
 * - `createHexEnvelopeAudioParser` — "POST JSON, get hex-encoded audio back
 *   inside a `base_resp`-enveloped JSON body" — used today by
 *   `providers/minimax.ts` and `providers/senseaudio.ts`'s TTS renderers,
 *   which were verified (by reading both files in full) to share this
 *   exact structure down to the literal error-message templates, modulo a
 *   provider-tag string.
 *
 * OpenAI and AIHubMix also share the direct image reader below, preserving
 * their distinct status and JSON error tags. SenseAudio's image response
 * needs its own envelope checks and a second SSRF-guarded fetch mid-parse.
 * Vendor-specific envelopes stay custom
 * `VendorResponseParser` functions, which is the expected, legitimate
 * outcome for a vendor whose wire shape doesn't actually match another
 * vendor's — see this package's `vendor-adapter.ts` module doc for why
 * `parseResponse` is a function, not a further declarative shape.
 */
import { parseOpenAICompatibleJson, truncate, withRequestInit } from './openai-compatible.js';
import { assertAndFetchExternalAsset } from './ssrf-guard.js';
import type { MediaRawBytesParserOptions, MediaVendorAdapter } from '@jini-ai/core/contracts/site/media-provider-contribution';
import type { RenderContext, VendorResponseParser } from './types.js';

/** OpenAI and AIHubMix decode b64_json verbatim (including data-URL prefixes).
 * Keep that behavior separate from bytesFromOpenAICompatibleData's prefix stripping and narrowing.
 * Azure changes only the HTTP-status tag; JSON/data/download errors retain the provider tag.
 */
export async function readDirectOpenAIImageBytes(
  { resp, ctx, providerTag }: { resp: Response; ctx: RenderContext; providerTag: string },
  { statusTag = providerTag }: { statusTag?: string } = {},
): Promise<Buffer> {
  const data = await parseOpenAICompatibleJson({ resp, providerTag }, { statusTag }) as { data?: Array<{ b64_json?: string; url?: string }> };
  const entry = Array.isArray(data.data) ? data.data[0] : undefined;
  if (!entry) throw new Error(`${providerTag} response had no data[0]`);
  if (entry.b64_json) return Buffer.from(entry.b64_json, 'base64');
  if (!entry.url) throw new Error(`${providerTag} response had neither b64_json nor url`);
  const imgResp = await assertAndFetchExternalAsset({ url: entry.url }, { ...ctx, init: withRequestInit(ctx) });
  if (!imgResp.ok) throw new Error(`${providerTag} image fetch ${imgResp.status}`);
  return Buffer.from(await imgResp.arrayBuffer());
}

function mediaErrorExcerpt(text: string, headers: HeadersInit | undefined, maxLength: number): string {
  const values = [...new Headers(headers).values()];
  // Providers can echo either the complete Authorization header or just its credential.
  const exactSecrets = values.flatMap(value => [value, value.replace(/^(Bearer|Basic) /i, '')]);
  return truncate({ s: sanitizeUntrustedText({ text }, { exactSecrets, maxLength: Number.MAX_SAFE_INTEGER }), n: maxLength });
}

type Resolvable<T, Args extends object> = T | ((required: Args) => T);

function resolve<T, Args extends object>(value: Resolvable<T, Args>, args: Args): T {
  return typeof value === 'function' ? (value as (required: Args) => T)(args) : value;
}

export interface RawBytesParserOptions<Meta> extends Omit<MediaRawBytesParserOptions<Meta>, 'errorTag' | 'zeroBytesMessage' | 'suggestedExt'> {
  /** Used in the `${tag} ${status}: ${truncated body}` message thrown on a non-OK response. A function receives the request's `meta` (e.g. so a dynamically-computed azure/non-azure tag survives the port — see `providers/openai.ts`). */
  readonly errorTag: Resolvable<string, { meta: Meta }>;
  /** Thrown verbatim when the response body decodes to zero bytes. */
  readonly zeroBytesMessage: Resolvable<string, { meta: Meta }>;
  /** Builds the successful `RenderResult.providerNote`. */
  readonly note: (required: { bytes: Buffer; meta: Meta }) => string;
  /** The successful `RenderResult.suggestedExt`. */
  readonly suggestedExt: Resolvable<string, { bytes: Buffer; meta: Meta }>;
}

/**
 * A `VendorResponseParser` for vendors that return raw bytes directly (no
 * JSON envelope): non-OK -> read text, throw a tagged/truncated error;
 * otherwise read the full body as bytes, throw on zero bytes, else build a
 * `RenderResult` via `note`/`suggestedExt`. This is the exact control flow
 * `fishaudio.ts`'s `renderFishAudioTTS` and `openai.ts`'s
 * `renderOpenAISpeech` each independently hand-wrote before this pass.
 */
export function createRawBytesParser<Meta = undefined>(options: RawBytesParserOptions<Meta>): MediaVendorAdapter<Meta>['parseResponse'] {
  return async ({ resp, request }) => {
    if (!resp.ok) {
      const text = await resp.text();
      const tag = resolve(options.errorTag, { meta: request.meta });
      throw new Error(`${tag} ${resp.status}: ${mediaErrorExcerpt(text, request.init.headers, 240)}`);
    }
    const bytes = Buffer.from(await resp.arrayBuffer());
    if (bytes.length === 0) {
      throw new Error(resolve(options.zeroBytesMessage, { meta: request.meta }));
    }
    return {
      bytes,
      providerNote: options.note({ bytes, meta: request.meta }),
      suggestedExt: resolve(options.suggestedExt, { bytes, meta: request.meta }),
    };
  };
}

/** The `meta` shape `createHexEnvelopeAudioParser` needs to build a `providerNote` — the resolved wire model id and voice id, both already computed by the adapter's `buildRequest`. */
export interface HexEnvelopeAudioMeta {
  readonly wireModel: string;
  readonly voiceId: string;
}

interface HexEnvelopeAudioResponse {
  readonly base_resp?: { readonly status_code?: number; readonly status_msg?: string };
  readonly data?: { readonly audio?: string };
  readonly extra_info?: { readonly audio_length?: number };
}

export interface HexEnvelopeAudioParserOptions {
  /** Used verbatim as the tag in every error this parser can throw (`${errorTag} ${status}: ...`, `${errorTag} non-JSON: ...`, `${errorTag} api error ...: ...`, `${errorTag} response missing data.audio`, `${errorTag} decoded zero bytes`) — e.g. `'minimax tts'` / `'senseaudio tts'`. */
  readonly errorTag: string;
  /** Used as the `providerNote`'s `<providerId>/<wireModel> · <voiceId> · <seconds>s · <bytes> bytes` prefix — e.g. `'minimax'` / `'senseaudio'`. */
  readonly providerId: string;
}

/**
 * A `VendorResponseParser` for vendors whose TTS response wraps hex-encoded
 * audio inside a `base_resp`-enveloped JSON body (an HTTP 200 can still be
 * a *logical* failure) — the exact shape MiniMax's and SenseAudio's TTS
 * endpoints both independently return, verified identical (down to the
 * literal error-message templates) by reading both origin renderers in
 * full. `extra_info.audio_length` is milliseconds; the note rounds it to
 * tenths of a second. `seconds` is `'?'` when absent, matching both vendors'
 * own formatting. MiniMax's `/v1/t2a_v2` response contract is documented at
 * https://platform.minimax.io/docs/api-reference/speech-t2a-http; the explicit
 * field units are also listed by its hosted API adapter at
 * https://help.aliyun.com/zh/model-studio/minimax-synchronous-speech-synthesis-api.
 */
export function createHexEnvelopeAudioParser<Meta extends HexEnvelopeAudioMeta>(
  options: HexEnvelopeAudioParserOptions,
): VendorResponseParser<Meta> {
  const { errorTag } = options;
  return async ({ resp, request }) => {
    const respText = await resp.text();
    if (!resp.ok) {
      throw new Error(`${errorTag} ${resp.status}: ${mediaErrorExcerpt(respText, request.init.headers, 240)}`);
    }
    const data = parseHexEnvelopeBody({ respText, errorTag, headers: request.init.headers });
    const bytes = decodeHexEnvelopeAudio({ data, errorTag });
    const seconds = formatAudioSeconds(data.extra_info?.audio_length);
    return {
      bytes,
      providerNote: `${options.providerId}/${request.meta.wireModel} · ${request.meta.voiceId} · ${seconds}s · ${bytes.length} bytes`,
      suggestedExt: '.mp3',
    };
  };
}

/** Parses an OK hex-envelope body and rejects a non-JSON body or a logical (`base_resp.status_code !== 0`) failure. */
function parseHexEnvelopeBody(required: { respText: string; errorTag: string; headers: HeadersInit | undefined }): HexEnvelopeAudioResponse {
  const { respText, errorTag, headers } = required;
  let data: HexEnvelopeAudioResponse;
  try {
    data = JSON.parse(respText);
  } catch {
    throw new Error(`${errorTag} non-JSON: ${mediaErrorExcerpt(respText, headers, 200)}`);
  }
  if (data.base_resp && data.base_resp.status_code !== 0) {
    throw new Error(`${errorTag} api error ${data.base_resp.status_code}: ${mediaErrorExcerpt(String(data.base_resp.status_msg || 'unknown'), headers, 240)}`);
  }
  return data;
}

/** Decodes `data.audio` hex into bytes, refusing a missing/non-string/empty payload or one that decodes to zero bytes. */
function decodeHexEnvelopeAudio(required: { data: HexEnvelopeAudioResponse; errorTag: string }): Buffer {
  const { data, errorTag } = required;
  const hex = data.data?.audio;
  if (typeof hex !== 'string' || !hex) {
    throw new Error(`${errorTag} response missing data.audio`);
  }
  const bytes = Buffer.from(hex, 'hex');
  if (bytes.length === 0) {
    throw new Error(`${errorTag} decoded zero bytes`);
  }
  return bytes;
}

/** `audio_length` milliseconds rounded to tenths of a second; `'?'` when absent (or 0), matching both vendors' own formatting. */
function formatAudioSeconds(audioLength: number | undefined): number | '?' {
  return audioLength ? Math.round(audioLength / 100) / 10 : '?';
}
