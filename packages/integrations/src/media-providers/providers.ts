/**
 * The multi-vendor media-provider/model catalogue — reference data, not
 * product identity. Ported near-verbatim from OD's
 * `apps/daemon/src/media/models.ts`; every provider id/label/hint here names
 * a real third-party vendor (OpenAI, Fal.ai, ElevenLabs, ...), not an OD
 * concept, so per the AGENTS.md boundary rule (no product-identity strings)
 * it ports as data. See `archived provenance ledger` for exactly what was dropped.
 */
import type { AudioKind, MediaSurface } from './types.js';
import type { MediaModel, MediaProvider } from '@jini-ai/core/contracts/site/media-providers-catalog';

/** One adapter-owned endpoint catalog; protocols and UI presets project this data. */
/** The OpenAI-compatible custom image endpoint's provider id. */
const CUSTOM_IMAGE_PROVIDER_ID = 'custom-image';

export const VENDOR_API_BASE_URLS = {
  deepinfra: 'https://api.deepinfra.com/v1/openai',
  anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com/v1', azure: '',
  google: 'https://generativelanguage.googleapis.com', openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1', volcengine: 'https://ark.cn-beijing.volces.com/api/v3',
  imagerouter: 'https://api.imagerouter.io/v1/openai', comfyui: 'http://127.0.0.1:8188',
  bfl: 'https://api.bfl.ai', fal: 'https://fal.run', leonardo: 'https://cloud.leonardo.ai/api/rest/v1',
  replicate: 'https://api.replicate.com', minimax: 'https://api.minimaxi.chat/v1',
  elevenlabs: 'https://api.elevenlabs.io', fishaudio: 'https://api.fish.audio',
  senseaudio: 'https://api.senseaudio.cn', aihubmix: 'https://aihubmix.com/v1', tavily: 'https://api.tavily.com',
} as const;

/** Old UI ids remain accepted at boundaries; canonical ids match the existing dispatch catalog. */
export const MEDIA_PROVIDER_ID_ALIASES: Readonly<Record<string, string>> = {
  'nano-banana': 'nanobanana', 'custom-image-api': CUSTOM_IMAGE_PROVIDER_ID, 'fal-ai': 'fal',
  'leonardo-ai': 'leonardo', 'tavily-search': 'tavily', 'volcengine-ark': 'volcengine',
};
/** Resolve legacy aliases without changing unknown extension IDs. `aliases` is host-injected legacy ids layered over the built-in table. @complexity O(1). */
export function canonicalMediaProviderId({ id }: { id: string }, { aliases = {} }: { aliases?: Readonly<Record<string, string>> } = {}): string {
  if (Object.prototype.hasOwnProperty.call(aliases, id)) return aliases[id]!;
  return Object.prototype.hasOwnProperty.call(MEDIA_PROVIDER_ID_ALIASES, id) ? MEDIA_PROVIDER_ID_ALIASES[id]! : id;
}
/** Canonical entries win conflicts, so an old alias can never replace a newer explicit edit.
 * Returns a copy without changing supplied values or reading credentials. @complexity O(n) entries. */
export function normalizeMediaProviderMap<T>({ providers }: { providers: Readonly<Record<string, T>> }, { aliases = {} }: { aliases?: Readonly<Record<string, string>> } = {}): Record<string, T> {
  const entries = Object.entries(providers);
  const canonical = (id: string) => canonicalMediaProviderId({ id }, { aliases });
  return Object.fromEntries([
    ...entries.filter(([id]) => canonical(id) !== id).map(([id, value]) => [canonical(id), value]),
    ...entries.filter(([id]) => canonical(id) === id),
  ]);
}
/** Host-injected UI policy; reuse the catalog's existing identity and normalization owner. */
export const mediaProviderCatalogPolicy = { canonicalMediaProviderId, normalizeMediaProviderMap };

export const MEDIA_PROVIDERS: readonly MediaProvider[] = [
  { id: 'deepinfra', label: 'DeepInfra', hint: 'FLUX, Qwen and Pruna', integrated: true, defaultBaseUrl: VENDOR_API_BASE_URLS.deepinfra },
  { id: 'openai', label: 'OpenAI', hint: 'gpt-image-2 / dall-e-3', integrated: true, defaultBaseUrl: VENDOR_API_BASE_URLS.openai },
  { id: 'volcengine', label: 'Volcengine Ark (Doubao)', hint: 'Seedance 2.0 / Seedream', integrated: true, defaultBaseUrl: VENDOR_API_BASE_URLS.volcengine },
  { id: 'hyperframes', label: 'HyperFrames', hint: 'Local HTML -> MP4 renderer', integrated: false, credentialsRequired: false, settingsVisible: false },
  { id: 'nanobanana', label: 'Nano Banana', hint: 'Google official by default; custom gateway configurable', integrated: true, defaultBaseUrl: VENDOR_API_BASE_URLS.google },
  { id: 'imagerouter', label: 'ImageRouter', hint: 'OpenAI-compatible image + video routing', integrated: true, defaultBaseUrl: VENDOR_API_BASE_URLS.imagerouter, docsUrl: 'https://docs.imagerouter.io/api-reference/image-generation/' },
  { id: 'openrouter', label: 'OpenRouter', hint: 'Unified gateway for image + video models', integrated: true, credentialsRequired: true, settingsVisible: true, defaultBaseUrl: VENDOR_API_BASE_URLS.openrouter, docsUrl: 'https://openrouter.ai/settings/keys' },
  { id: CUSTOM_IMAGE_PROVIDER_ID, label: 'Custom Media API', hint: 'OpenAI-compatible images/generations + images/edits (local or cloud)', integrated: true, docsUrl: 'https://platform.openai.com/docs/api-reference/images' },
  { id: 'comfyui', label: 'ComfyUI', hint: 'Local JSON workflow server (planned adapter)', integrated: false, defaultBaseUrl: VENDOR_API_BASE_URLS.comfyui, docsUrl: 'https://docs.comfy.org/development/core-concepts/workflow' },
  { id: 'bfl', label: 'Black Forest Labs', hint: 'FLUX 1.1 Pro / FLUX Pro / Dev', integrated: false, defaultBaseUrl: VENDOR_API_BASE_URLS.bfl },
  { id: 'fal', label: 'Fal.ai', hint: 'FLUX / Sora / Veo / Wan / Ideogram / Recraft and any fal-ai/* model', integrated: false, defaultBaseUrl: VENDOR_API_BASE_URLS.fal },
  { id: 'leonardo', label: 'Leonardo.ai', hint: 'Phoenix / Kino XL / FLUX', integrated: false, credentialsRequired: true, settingsVisible: true, defaultBaseUrl: VENDOR_API_BASE_URLS.leonardo },
  { id: 'replicate', label: 'Replicate', hint: 'FLUX / SDXL / Ideogram', integrated: false, defaultBaseUrl: VENDOR_API_BASE_URLS.replicate },
  { id: 'google', label: 'Google AI / Vertex', hint: 'Imagen 4 / Veo 3 / Lyria', integrated: false },
  { id: 'kling', label: 'Kuaishou Kling', hint: 'Kling 1.6 / 2.0 video', integrated: false },
  { id: 'midjourney', label: 'Midjourney (proxy)', hint: 'midjourney-v7', integrated: false },
  { id: 'minimax', label: 'MiniMax', hint: 'TTS / video-01', integrated: true, defaultBaseUrl: VENDOR_API_BASE_URLS.minimax },
  { id: 'suno', label: 'Suno', hint: 'Music generation', integrated: false },
  { id: 'udio', label: 'Udio', hint: 'Music generation', integrated: false },
  { id: 'elevenlabs', label: 'ElevenLabs', hint: 'Voice / SFX', integrated: true, defaultBaseUrl: VENDOR_API_BASE_URLS.elevenlabs, docsUrl: 'https://elevenlabs.io/app/settings/api-keys' },
  { id: 'fishaudio', label: 'FishAudio', hint: 'Speech / voice clone', integrated: true, defaultBaseUrl: VENDOR_API_BASE_URLS.fishaudio },
  { id: 'senseaudio', label: 'SenseAudio', hint: '', integrated: true, defaultBaseUrl: VENDOR_API_BASE_URLS.senseaudio, docsUrl: 'https://docs.senseaudio.cn' },
  {
    id: 'aihubmix',
    label: 'AIHubMix',
    hint: 'OpenAI-compatible aggregator · image + speech',
    integrated: true,
    credentialsRequired: true,
    settingsVisible: true,
    defaultBaseUrl: VENDOR_API_BASE_URLS.aihubmix,
    docsUrl: 'https://docs.aihubmix.com',
  },
  { id: 'tavily', label: 'Tavily Search', hint: 'Agent-callable web research', integrated: true, defaultBaseUrl: VENDOR_API_BASE_URLS.tavily },
  { id: 'stub', label: 'Stub (placeholder)', hint: 'Deterministic local placeholder bytes', integrated: true },
] as const;

export const IMAGE_MODELS: readonly MediaModel[] = [
  { id: 'black-forest-labs/FLUX-2-pro', label: 'FLUX 2 Pro', hint: 'DeepInfra', provider: 'deepinfra', caps: ['t2i', 'i2i'] },
  { id: 'Qwen/Qwen-Image-3.0-Pro', label: 'Qwen Image 3.0 Pro', hint: 'DeepInfra', provider: 'deepinfra', caps: ['t2i', 'i2i'] },
  { id: 'gpt-image-2', label: 'gpt-image-2', hint: 'OpenAI · 4K, native multimodal', provider: 'openai', caps: ['t2i', 'i2i', 'inpaint'], default: true },
  { id: 'gpt-image-1.5', label: 'gpt-image-1.5', hint: 'OpenAI · 4× faster than gpt-image-1', provider: 'openai', caps: ['t2i', 'i2i', 'inpaint'] },
  { id: 'gpt-image-1', label: 'gpt-image-1', hint: 'OpenAI · ChatGPT native', provider: 'openai', caps: ['t2i', 'i2i', 'inpaint'] },
  { id: 'gpt-image-1-mini', label: 'gpt-image-1-mini', hint: 'OpenAI · low-cost variant', provider: 'openai', caps: ['t2i', 'i2i'] },
  { id: 'dall-e-3', label: 'dall-e-3', hint: 'OpenAI · classic', provider: 'openai', caps: ['t2i'] },
  { id: 'dall-e-2', label: 'dall-e-2', hint: 'OpenAI · legacy', provider: 'openai', caps: ['t2i'] },
  { id: 'doubao-seedream-3-0-t2i-250415', label: 'seedream-3.0', hint: 'ByteDance · Doubao image', provider: 'volcengine', caps: ['t2i'] },
  { id: 'doubao-seededit-3-0-i2i-250628', label: 'seededit-3.0', hint: 'ByteDance · image edit', provider: 'volcengine', caps: ['i2i'] },
  { id: 'senseaudio-image-2.0-260319', label: 'senseaudio-image-2.0', hint: 'SenseAudio · multi-aspect, latest', provider: 'senseaudio', caps: ['t2i', 'i2i'] },
  { id: 'senseaudio-image-1.0-260319', label: 'senseaudio-image-1.0', hint: 'SenseAudio · standard', provider: 'senseaudio', caps: ['t2i', 'i2i'] },
  { id: 'doubao-seedream-5-0-260128', label: 'seedream-5.0', hint: 'SenseAudio · ByteDance Seedream 5.0 hi-res', provider: 'senseaudio', caps: ['t2i', 'i2i'] },
  { id: 'aihubmix-gpt-image-1', label: 'gpt-image-1 (AIHubMix)', hint: 'AIHubMix · OpenAI gpt-image-1', provider: 'aihubmix', caps: ['t2i', 'i2i'] },
  { id: 'aihubmix-dall-e-3', label: 'dall-e-3 (AIHubMix)', hint: 'AIHubMix · OpenAI DALL·E 3', provider: 'aihubmix', caps: ['t2i'] },
  { id: 'gemini-3.1-flash-image-preview', label: 'nano-banana-2', hint: 'Nano Banana · text-to-image', provider: 'nanobanana', caps: ['t2i'] },
  { id: 'openai/gpt-image-2', label: 'openai/gpt-image-2', hint: 'ImageRouter · routed GPT Image', provider: 'imagerouter', caps: ['t2i'] },
  { id: 'openai/gpt-image-1.5', label: 'openai/gpt-image-1.5', hint: 'ImageRouter · routed GPT Image', provider: 'imagerouter', caps: ['t2i'] },
  { id: 'black-forest-labs/FLUX-1.1-pro', label: 'FLUX-1.1-pro', hint: 'ImageRouter · Black Forest Labs', provider: 'imagerouter', caps: ['t2i'] },
  { id: 'openrouter/google/gemini-2.5-flash-image', label: 'gemini-flash-image (OR)', hint: 'OpenRouter · Gemini', provider: 'openrouter', caps: ['t2i'] },
  { id: 'openrouter/black-forest-labs/flux-1.1-pro', label: 'flux-1.1-pro (OR)', hint: 'OpenRouter · BFL', provider: 'openrouter', caps: ['t2i'] },
  { id: 'openrouter/recraft/recraft-v3', label: 'recraft-v3 (OR)', hint: 'OpenRouter · Recraft', provider: 'openrouter', caps: ['t2i'] },
  { id: CUSTOM_IMAGE_PROVIDER_ID, label: CUSTOM_IMAGE_PROVIDER_ID, hint: 'Custom · OpenAI-compatible endpoint', provider: CUSTOM_IMAGE_PROVIDER_ID, caps: ['t2i', 'i2i'] },
  { id: 'flux-1.1-pro', label: 'flux-1.1-pro', hint: 'BFL · flagship', provider: 'bfl', caps: ['t2i', 'i2i'] },
  { id: 'flux-pro', label: 'flux-pro', hint: 'BFL', provider: 'bfl', caps: ['t2i'] },
  { id: 'flux-dev', label: 'flux-dev', hint: 'BFL · open weights', provider: 'bfl', caps: ['t2i'] },
  { id: 'flux-schnell', label: 'flux-schnell', hint: 'BFL · fast', provider: 'bfl', caps: ['t2i'] },
  { id: 'flux-kontext-pro', label: 'flux-kontext-pro', hint: 'BFL · in-context edits', provider: 'bfl', caps: ['t2i', 'i2i'] },
  { id: 'imagen-4', label: 'imagen-4', hint: 'Google · latest', provider: 'google', caps: ['t2i'] },
  { id: 'imagen-3', label: 'imagen-3', hint: 'Google', provider: 'google', caps: ['t2i'] },
  { id: 'gemini-3-pro-image-preview', label: 'gemini-3-pro-image', hint: 'Google · Nano Banana Pro', provider: 'google', caps: ['t2i', 'i2i'] },
  { id: 'ideogram-v2', label: 'ideogram-v2', hint: 'Replicate · typography', provider: 'replicate', caps: ['t2i'] },
  { id: 'sdxl', label: 'stable-diffusion-xl', hint: 'Replicate · SDXL', provider: 'replicate', caps: ['t2i'] },
  { id: 'flux-pro-ultra', label: 'flux-pro-ultra', hint: 'Fal · FLUX 1.1 Pro Ultra · highest quality (~60–180s)', provider: 'fal', caps: ['t2i'] },
  { id: 'flux-dev-fal', label: 'flux-dev (fal)', hint: 'Fal · FLUX Dev · balanced quality/speed (~15–40s)', provider: 'fal', caps: ['t2i'] },
  { id: 'flux-schnell-fal', label: 'flux-schnell (fal)', hint: 'Fal · FLUX Schnell · fastest (~3–8s)', provider: 'fal', caps: ['t2i'] },
  { id: 'ideogram-v3-fal', label: 'ideogram-v3', hint: 'Fal · Ideogram v3 · typography + design (~15–30s)', provider: 'fal', caps: ['t2i'] },
  { id: 'recraft-v3-fal', label: 'recraft-v3', hint: 'Fal · Recraft v3 · vector + illustration (~15–30s)', provider: 'fal', caps: ['t2i'] },
  { id: 'sd-3.5', label: 'stable-diffusion-3.5', hint: 'Fal · SD 3.5 (~20–40s)', provider: 'fal', caps: ['t2i'] },
  { id: 'leonardo-phoenix', label: 'Phoenix', hint: 'Leonardo · versatile', provider: 'leonardo', caps: ['t2i'] },
  { id: 'leonardo-kino-xl', label: 'Kino XL', hint: 'Leonardo · cinematic', provider: 'leonardo', caps: ['t2i'] },
  { id: 'leonardo-flux-dev', label: 'FLUX Dev', hint: 'Leonardo · FLUX', provider: 'leonardo', caps: ['t2i'] },
  { id: 'leonardo-flux-schnell', label: 'FLUX Schnell', hint: 'Leonardo · fast', provider: 'leonardo', caps: ['t2i'] },
  { id: 'leonardo-anime-pastel', label: 'Anime Pastel Dream', hint: 'Leonardo · anime', provider: 'leonardo', caps: ['t2i'] },
  { id: 'midjourney-v7', label: 'midjourney-v7', hint: 'Midjourney · via proxy', provider: 'midjourney', caps: ['t2i'] },
] as const;

export const VIDEO_MODELS: readonly MediaModel[] = [
  { id: 'PrunaAI/p-video', label: 'Pruna p-video', hint: 'DeepInfra', provider: 'deepinfra', caps: ['t2v', 'i2v'], videoLengthRange: [1, 10] },
  { id: 'doubao-seedance-2-0-260128', label: 'seedance-2.0', hint: 'ByteDance · t2v + i2v + audio', provider: 'volcengine', caps: ['t2v', 'i2v', 'audio'], default: true },
  { id: 'doubao-seedance-2-0-fast-260128', label: 'seedance-2.0-fast', hint: 'ByteDance · faster, cheaper', provider: 'volcengine', caps: ['t2v', 'i2v', 'audio'] },
  { id: 'doubao-seedance-1-0-pro-250528', label: 'seedance-1.0-pro', hint: 'ByteDance · 1.0', provider: 'volcengine', caps: ['t2v', 'i2v'] },
  { id: 'doubao-seedance-1-0-lite-i2v-250428', label: 'seedance-1.0-lite-i2v', hint: 'ByteDance · image-to-video', provider: 'volcengine', caps: ['i2v'] },
  { id: 'doubao-seedance-1-0-lite-t2v-250428', label: 'seedance-1.0-lite-t2v', hint: 'ByteDance · text-to-video', provider: 'volcengine', caps: ['t2v'] },
  { id: 'openrouter/bytedance/seedance-2.0:1080p', label: 'seedance-2.0 1080p (OR)', hint: 'OpenRouter · ByteDance · 1080p', provider: 'openrouter', caps: ['t2v', 'i2v'], default: true },
  { id: 'openrouter/bytedance/seedance-2.0', label: 'seedance-2.0 720p (OR)', hint: 'OpenRouter · ByteDance · 720p', provider: 'openrouter', caps: ['t2v', 'i2v'] },
  { id: 'openrouter/bytedance/seedance-2.0:480p', label: 'seedance-2.0 480p (OR)', hint: 'OpenRouter · ByteDance · 480p', provider: 'openrouter', caps: ['t2v', 'i2v'] },
  { id: 'openrouter/google/veo-3.1', label: 'veo-3.1 (OR)', hint: 'OpenRouter · Google', provider: 'openrouter', caps: ['t2v', 'i2v', 'audio'] },
  { id: 'openrouter/alibaba/wan-2.7', label: 'wan-2.7 (OR)', hint: 'OpenRouter · Alibaba', provider: 'openrouter', caps: ['t2v', 'i2v'] },
  { id: 'openrouter/kwaivgi/kling-v3.0-pro', label: 'kling-v3.0-pro (OR)', hint: 'OpenRouter · Kuaishou', provider: 'openrouter', caps: ['t2v', 'i2v'] },
  { id: 'xAI/grok-imagine-video', label: 'xAI/grok-imagine-video', hint: 'ImageRouter · routed video', provider: 'imagerouter', caps: ['t2v', 'audio'] },
  { id: 'bytedance/seedance-1.5-pro', label: 'seedance-1.5-pro', hint: 'ImageRouter · Bytedance', provider: 'imagerouter', caps: ['t2v'] },
  { id: 'google/veo-3.1-lite', label: 'veo-3.1-lite', hint: 'ImageRouter · Google', provider: 'imagerouter', caps: ['t2v'] },
  { id: 'kling-2.0', label: 'kling-2.0', hint: 'Kuaishou · latest', provider: 'kling', caps: ['t2v', 'i2v'] },
  { id: 'kling-1.6', label: 'kling-1.6', hint: 'Kuaishou', provider: 'kling', caps: ['t2v', 'i2v'] },
  { id: 'kling-1.5', label: 'kling-1.5', hint: 'Kuaishou', provider: 'kling', caps: ['t2v', 'i2v'] },
  { id: 'veo-3', label: 'veo-3', hint: 'Google · sound-on', provider: 'google', caps: ['t2v', 'audio'] },
  { id: 'veo-2', label: 'veo-2', hint: 'Google', provider: 'google', caps: ['t2v'] },
  { id: 'veo-3-fal', label: 'veo-3 (fal)', hint: 'Fal · Google Veo 3 · sound-on', provider: 'fal', caps: ['t2v', 'audio'] },
  { id: 'veo-2-fal', label: 'veo-2 (fal)', hint: 'Fal · Google Veo 2', provider: 'fal', caps: ['t2v'] },
  { id: 'wan-2.1-t2v', label: 'wan-2.1-t2v', hint: 'Fal · Wan 2.1 text-to-video', provider: 'fal', caps: ['t2v'] },
  { id: 'wan-2.1-i2v', label: 'wan-2.1-i2v', hint: 'Fal · Wan 2.1 image-to-video', provider: 'fal', caps: ['i2v'] },
  { id: 'seedance-1-pro-fal', label: 'seedance-1-pro (fal)', hint: 'Fal · Seedance 1 Pro', provider: 'fal', caps: ['t2v', 'i2v'] },
  { id: 'kling-2.1-t2v-fal', label: 'kling-2.1 (fal)', hint: 'Fal · Kling 2.1 Pro text-to-video', provider: 'fal', caps: ['t2v'] },
  { id: 'sora-2', label: 'sora-2', hint: 'Fal · OpenAI Sora 2', provider: 'fal', caps: ['t2v'] },
  { id: 'sora-2-pro', label: 'sora-2-pro', hint: 'Fal · OpenAI Sora 2 Pro', provider: 'fal', caps: ['t2v'] },
  { id: 'minimax-video-01', label: 'video-01', hint: 'MiniMax · Hailuo', provider: 'minimax', caps: ['t2v', 'i2v'] },
  { id: 'hyperframes-html', label: 'hyperframes-html', hint: 'HyperFrames · local HTML renderer', provider: 'hyperframes', caps: ['t2v'] },
] as const;

export const AUDIO_MODELS_BY_KIND: Readonly<Record<AudioKind, readonly MediaModel[]>> = {
  music: [
    { id: 'suno-v5', label: 'suno-v5', hint: 'Suno · default', provider: 'suno', caps: ['music'], default: true },
    { id: 'suno-v4-5', label: 'suno-v4.5', hint: 'Suno', provider: 'suno', caps: ['music'] },
    { id: 'udio-v2', label: 'udio-v2', hint: 'Udio', provider: 'udio', caps: ['music'] },
    { id: 'lyria-2', label: 'lyria-2', hint: 'Google', provider: 'google', caps: ['music'] },
  ],
  speech: [
    { id: 'minimax-tts', label: 'minimax-tts', hint: 'MiniMax', provider: 'minimax', caps: ['tts'], default: true },
    { id: 'fish-speech-2', label: 'fish-speech-2', hint: 'FishAudio', provider: 'fishaudio', caps: ['tts', 'voice-clone'] },
    { id: 'elevenlabs-v3', label: 'elevenlabs-v3', hint: 'ElevenLabs', provider: 'elevenlabs', caps: ['tts', 'voice-clone'] },
    { id: 'senseaudio-tts', label: 'senseaudio-tts', hint: 'SenseAudio', provider: 'senseaudio', caps: ['tts', 'voice-clone'] },
    { id: 'doubao-tts', label: 'doubao-tts', hint: 'Volcengine', provider: 'volcengine', caps: ['tts'] },
    { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', hint: 'OpenAI', provider: 'openai', caps: ['tts'] },
    { id: 'aihubmix-tts-1', label: 'tts-1 (AIHubMix)', hint: 'AIHubMix · OpenAI tts-1', provider: 'aihubmix', caps: ['tts'] },
  ],
  sfx: [
    { id: 'elevenlabs-sfx', label: 'elevenlabs-sfx', hint: 'ElevenLabs SFX', provider: 'elevenlabs', caps: ['sfx'], default: true },
    { id: 'audiocraft', label: 'audiocraft', hint: 'Meta · open', provider: 'replicate', caps: ['sfx', 'music'] },
  ],
} as const;

export const MEDIA_ASPECTS: readonly string[] = ['1:1', '16:9', '9:16', '4:3', '3:4'];
export const VIDEO_LENGTHS_SEC: readonly number[] = [3, 5, 8, 10, 15, 30];
export const AUDIO_DURATIONS_SEC: readonly number[] = [5, 10, 15, 30, 60, 120];

/** Finds a model by id across every surface (image, video, and all three audio kinds). */
export function findMediaModel({ id }: { id: string }): MediaModel | null {
  const all = [
    ...IMAGE_MODELS,
    ...VIDEO_MODELS,
    ...AUDIO_MODELS_BY_KIND.music,
    ...AUDIO_MODELS_BY_KIND.speech,
    ...AUDIO_MODELS_BY_KIND.sfx,
  ];
  return all.find((m) => m.id === id) ?? null;
}

/** Finds a provider by id in `MEDIA_PROVIDERS`. */
export function findProvider({ id }: { id: string }): MediaProvider | null {
  return MEDIA_PROVIDERS.find((p) => p.id === canonicalMediaProviderId({ id })) ?? null;
}

/** Returns the model list for a surface; `audioKind` selects which audio sub-list (defaults to `'music'`). */
export function modelsForSurface({ surface }: { surface: MediaSurface }, { audioKind }: { audioKind?: AudioKind | undefined } = {}): readonly MediaModel[] {
  if (surface === 'image') return IMAGE_MODELS;
  if (surface === 'video') return VIDEO_MODELS;
  // AUDIO_MODELS_BY_KIND is a Record<AudioKind, ...>, so indexing with a
  // valid AudioKind is exhaustive — no fallback branch needed (unlike the
  // origin's untyped JS, where `|| AUDIO_MODELS_BY_KIND.music` guarded
  // against an unvalidated string key).
  const kind = audioKind ?? 'music';
  return AUDIO_MODELS_BY_KIND[kind];
}

/**
 * Standard (non-product-scoped) credential env var names each provider's own
 * SDK/docs recognize, in priority order. De-branded from OD's
 * `apps/daemon/src/media/config.ts` `PROVIDER_ENV_CANDIDATES`: that map led
 * every provider with an `OD_*`-prefixed project-scoped override var, which
 * is a host concern (a project-local secrets layer), not vendor reference
 * data — dropped here. A host that wants its own override var prepends it to
 * this list itself. Reference data only; this package never reads `process.env`.
 */
export const PROVIDER_CREDENTIAL_ENV_VARS: Readonly<Record<string, readonly string[]>> = {
  openai: ['OPENAI_API_KEY'],
  deepinfra: ['DEEPINFRA_API_KEY'],
  volcengine: ['ARK_API_KEY', 'VOLCENGINE_API_KEY'],
  nanobanana: ['GOOGLE_API_KEY', 'GEMINI_API_KEY'],
  imagerouter: ['IMAGEROUTER_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  [CUSTOM_IMAGE_PROVIDER_ID]: ['CUSTOM_IMAGE_API_KEY'],
  bfl: ['BFL_API_KEY'],
  fal: ['FAL_KEY'],
  replicate: ['REPLICATE_API_TOKEN'],
  google: ['GOOGLE_API_KEY', 'GEMINI_API_KEY'],
  kling: ['KLING_API_KEY'],
  minimax: ['MINIMAX_API_KEY'],
  elevenlabs: ['ELEVENLABS_API_KEY'],
  fishaudio: ['FISH_AUDIO_API_KEY'],
  senseaudio: ['SENSEAUDIO_API_KEY'],
  aihubmix: ['AIHUBMIX_API_KEY'],
  tavily: ['TAVILY_API_KEY'],
  leonardo: ['LEONARDO_API_KEY'],
} as const;

/** Providers the operator can actually configure a credential for.
 *
 * Two exclusions, both deliberate:
 * - `settingsVisible === false` — the vendor's own catalogue entry says it has no settings surface.
 *   `hyperframes` is the only entry with this set: it names a planned local HTML → MP4 renderer
 *   (`integrated: false`), not a working REST endpoint, so there is no API key to collect and no
 *   adapter anywhere in this package to route a credential to yet.
 * - `stub` — the deterministic local placeholder renderer. It takes no credential and exists for
 *   tests; showing it as a configurable vendor would be noise.
 *
 * Everything else stays, INCLUDING vendors with `integrated: false`. Those are real services with
 * real API keys whose request-shape this workspace has not ported yet; an operator can legitimately
 * store the key ahead of that, and hiding them would misrepresent the catalogue as smaller than it
 * is. */

export function isConfigurableMediaProvider({ provider }: { provider: { id: string; settingsVisible?: boolean } }): boolean {
  return provider.settingsVisible !== false && provider.id !== 'stub';
}
