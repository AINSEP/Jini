import { catalogMediaProviderContribution, type MediaProviderContribution } from './dispatch/catalog-contribution.js';
import { deepInfraImageAdapter } from './dispatch/providers/deepinfra-image.js';
import { deepInfraVideoAdapter } from './dispatch/providers/deepinfra-video.js';
import type { VendorAdapter } from './dispatch/types.js';

/** Supplies the DeepInfra models and adapters to a host-composed media provider registry. */
export function createDeepInfraMediaProviderContribution(): MediaProviderContribution {
  return catalogMediaProviderContribution({
    providerId: 'deepinfra',
    adapters: {
      // The registry erases each route's metadata type. Dispatch passes it back only to the adapter that produced it.
      image: deepInfraImageAdapter as unknown as VendorAdapter<never>,
      video: deepInfraVideoAdapter as unknown as VendorAdapter<never>,
    },
  });
}
