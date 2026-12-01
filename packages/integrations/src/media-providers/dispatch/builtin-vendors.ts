/** Host-owned built-in registration; importing adapters never mutates a registry. */
import type { VendorAdapterRegistry } from './vendor-registry-core.js';
import { aihubmixImageAdapter, aihubmixTTSAdapter } from './providers/aihubmix.js';
import { customImageAdapter } from './providers/custom-image.js';
import { elevenLabsTTSAdapter, elevenLabsSfxAdapter } from './providers/elevenlabs.js';
import { fishAudioTTSAdapter } from './providers/fishaudio.js';
import { imageRouterImageAdapter, imageRouterVideoAdapter } from './providers/imagerouter.js';
import { minimaxTTSAdapter } from './providers/minimax.js';
import { nanoBananaImageAdapter } from './providers/nanobanana.js';
import { openAIImageAdapter, openAISpeechAdapter } from './providers/openai.js';
import { openRouterImageAdapter } from './providers/openrouter.js';
import { senseAudioTTSAdapter, senseAudioImageAdapter } from './providers/senseaudio.js';
import { volcengineImageAdapter } from './providers/volcengine.js';

export function registerBuiltinVendorAdapters(
  { registry }: { registry: Pick<VendorAdapterRegistry, 'register'> },
  _optional: Record<string, never> = {},
): void {
  registry.register({ providerId: 'aihubmix', routeKey: 'image', adapter: aihubmixImageAdapter });
  registry.register({ providerId: 'aihubmix', routeKey: 'audio:speech', adapter: aihubmixTTSAdapter });
  registry.register({ providerId: 'custom-image', routeKey: 'image', adapter: customImageAdapter });
  registry.register({ providerId: 'elevenlabs', routeKey: 'audio:speech', adapter: elevenLabsTTSAdapter });
  registry.register({ providerId: 'elevenlabs', routeKey: 'audio:sfx', adapter: elevenLabsSfxAdapter });
  registry.register({ providerId: 'fishaudio', routeKey: 'audio:speech', adapter: fishAudioTTSAdapter });
  registry.register({ providerId: 'imagerouter', routeKey: 'image', adapter: imageRouterImageAdapter });
  registry.register({ providerId: 'imagerouter', routeKey: 'video', adapter: imageRouterVideoAdapter });
  registry.register({ providerId: 'minimax', routeKey: 'audio:speech', adapter: minimaxTTSAdapter });
  registry.register({ providerId: 'nanobanana', routeKey: 'image', adapter: nanoBananaImageAdapter });
  registry.register({ providerId: 'openai', routeKey: 'image', adapter: openAIImageAdapter });
  registry.register({ providerId: 'openai', routeKey: 'audio:speech', adapter: openAISpeechAdapter });
  registry.register({ providerId: 'openrouter', routeKey: 'image', adapter: openRouterImageAdapter });
  registry.register({ providerId: 'senseaudio', routeKey: 'audio:speech', adapter: senseAudioTTSAdapter });
  registry.register({ providerId: 'senseaudio', routeKey: 'image', adapter: senseAudioImageAdapter });
  registry.register({ providerId: 'volcengine', routeKey: 'image', adapter: volcengineImageAdapter });
}
