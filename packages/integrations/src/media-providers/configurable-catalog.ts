import type { MediaProviderOption } from '@jini-ai/core';
import { MEDIA_PROVIDERS, IMAGE_MODELS, VIDEO_MODELS, AUDIO_MODELS_BY_KIND, isConfigurableMediaProvider } from './providers.js';

/**
 * @file The provider roster a "Media providers" credentials screen renders, adapted from the real
 * vendor catalogue in this package's `media-providers`.
 *
 * The roster uses canonical engine ids so credentials match the dispatch and environment keys.
 *
 * ## Why the import is `/catalog` and not `/media-providers`
 *
 * The main this package's `media-providers` entry is a node-runtime barrel — it statically
 * reaches `node:crypto`/`node:fs`/`node:path`, `node:dns`, and `undici` through the dispatch
 * engine. `./media-providers/catalog` exists precisely so a browser bundle can take the vendor list
 * without any of that. Importing from the main entry here would drag the whole generation engine
 * into a browser bundle.
 */

/** Model ids this provider advertises across every surface, de-duplicated and stably ordered.
 *
 * `MediaProviderOption.models` is a flat list with no surface dimension, so image, video, and audio
 * models for one vendor collapse into a single picker. That is the component's shape, not a lossy
 * choice made here — and it is why the list is de-duplicated: a model offered on two surfaces would
 * otherwise appear twice in the dropdown.
 *
 * @complexity O(m) over the catalogue's models, once per provider at module load. */
function modelIdsFor(providerId: string): string[] {
  const everyModel = [...IMAGE_MODELS, ...VIDEO_MODELS, ...Object.values(AUDIO_MODELS_BY_KIND).flat()];
  return [...new Set(everyModel.filter((model) => model.provider === providerId).map((model) => model.id))];
}

/**
 * The real vendor roster, in `MediaProvidersTab`'s own option shape (`MediaProviderOption`).
 *
 * Computed once at module load: `MEDIA_PROVIDERS` is a frozen `as const` literal, so there is
 * nothing to recompute and a stable array identity keeps the tab from re-rendering on it.
 */
export const CONFIGURABLE_MEDIA_PROVIDER_CATALOG: readonly MediaProviderOption[] = MEDIA_PROVIDERS.filter(provider => isConfigurableMediaProvider({ provider })).map(
  (provider) => {
    const models = modelIdsFor(provider.id);
    return {
      id: provider.id,
      label: provider.label,
      ...(provider.defaultBaseUrl ? { defaultBaseUrl: provider.defaultBaseUrl } : {}),
      ...(models.length > 0 ? { models } : {}),
    };
  }
);

/** Resolve one configured provider using its host-bound, media-filtered list operation.
 * A successful empty list is authoritative. Never mix in names from another account. */
export async function listMediaProviderModels(
  { providerId }: { providerId: string },
  { list, onListFailure, catalog = CONFIGURABLE_MEDIA_PROVIDER_CATALOG }: {
    onListFailure?: (input: { providerId: string; error: unknown }) => void | Promise<void>;
    list?: (input: { providerId: string }) => Promise<readonly string[]>;
    catalog?: readonly MediaProviderOption[];
  } = {},
) {
  const fallback = () => ({
    source: 'offline-fallback' as const,
    models: [...(catalog.find(row => row.id === providerId)?.models ?? [])],
  });
  if (!list) return fallback();
  try {
    const ids = await list({ providerId });
    return { source: 'provider-api' as const, models: [...new Set(ids.map(id => id.trim()).filter(Boolean))] };
  } catch (error) {
    // Hosts own reporting. Even a failing observer must leave the offline list available.
    if (onListFailure) void Promise.allSettled([Promise.resolve().then(() => onListFailure({ providerId, error }))]);
    return fallback();
  }
}
