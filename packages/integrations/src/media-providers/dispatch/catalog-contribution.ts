import type {
  MediaContributionModel as MediaProviderModel, MediaProviderContribution as CoreMediaProviderContribution,
} from '@jini-ai/core/contracts/site/media-provider-contribution';
import { AUDIO_MODELS_BY_KIND, IMAGE_MODELS, MEDIA_PROVIDERS, VIDEO_MODELS } from '../providers.js';
import type { AudioKind } from '../types.js';
import type { VendorAdapter } from './types.js';

export type { MediaProviderModel };
export interface MediaProviderContribution extends CoreMediaProviderContribution<VendorAdapter<never>> {}

/** The static catalogue with each model's surface and catalogue index attached. */
export function builtinModels(): MediaProviderModel[] {
  const audio = (Object.keys(AUDIO_MODELS_BY_KIND) as AudioKind[]).flatMap(audioKind => AUDIO_MODELS_BY_KIND[audioKind].map(model => ({ ...model, surface: 'audio' as const, audioKind })));
  const all: MediaProviderModel[] = [
    ...IMAGE_MODELS.map(model => ({ ...model, surface: 'image' as const })),
    ...VIDEO_MODELS.map(model => ({ ...model, surface: 'video' as const })),
    ...audio,
  ];
  return all.map((model, order) => ({ ...model, order }));
}

/**
 * One catalogued provider as a contribution: its catalogue row, its catalogued models (with their
 * catalogue order, so list order is the same whoever registers them) and the adapters the caller brings.
 * Why: a vendor plugin ships only its adapters; the catalogue rows are generic reference data that stay here.
 * @throws {Error} When `providerId` is not a catalogued provider.
 * @complexity O(p + m) providers and models.
 */
export function catalogMediaProviderContribution(
  { providerId, adapters }: { providerId: string; adapters: Readonly<Record<string, VendorAdapter<never>>> },
  _optional: Record<string, never> = {},
): MediaProviderContribution {
  const provider = MEDIA_PROVIDERS.find(entry => entry.id === providerId);
  // Catch mismatched provider wiring at composition instead of dropping its models.
  if (provider === undefined) throw new Error(`media provider '${providerId}' is not in the catalogue`);
  return { provider, models: builtinModels().filter(model => model.provider === providerId), adapters };
}
