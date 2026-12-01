import { fakeLatencyDelay } from '../../../../utils/fake-latency.js';
import type { MediaProviderRowsPort } from '../../ports.js';
import type { MediaProviderMap } from '../../types.js';
import type { FakeMediaProvidersPortOptions } from '../../dependencies.js';

/**
 * Private per-provider transport fixture: a patch
 * merges into one entry and a removal drops one entry, so a test can prove another provider was
 * left alone. `saveError` rejects both writes without persisting.
 */
export function createFakeMediaProviderRowsPort(options: FakeMediaProvidersPortOptions = {}): MediaProviderRowsPort {
  let providers: MediaProviderMap = { ...(options.providers ?? {}) };
  const latencyMs = options.latencyMs ?? 0;
  const delay = fakeLatencyDelay({}, { latencyMs });
  const write = (apply: () => void): Promise<MediaProviderMap> => {
    if (options.saveError) return Promise.reject(new Error(options.saveError));
    apply();
    return delay({ value: { ...providers } });
  };

  return {
    fetchMediaProviders() {
      if (options.unreachable) return delay({ value: null });
      return delay({ value: { ...providers } });
    },
    applyProviderChanges({ removes, patches }, _optional = {}) {
      return write(() => {
        const next = { ...providers };
        for (const providerId of removes) delete next[providerId];
        for (const { providerId, fields } of patches) next[providerId] = { ...next[providerId], ...fields };
        providers = next;
      });
    },
    patchProvider({ providerId, fields }) {
      return write(() => {
        providers = { ...providers, [providerId]: { ...providers[providerId], ...fields } };
      });
    },
    removeProvider({ providerId }) {
      return write(() => {
        providers = Object.fromEntries(Object.entries(providers).filter(([id]) => id !== providerId));
      });
    },
  };
}
