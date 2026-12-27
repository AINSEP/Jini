import type { DeployOpsRegistry, DeployOpsReleaseReader } from '../ops-contracts.js';
import type { ReleaseFeedPort, SiteUpdateCallOptions } from './contracts.js';

/** Bind a loaded plugin's release feed to a host-selected repository and read-only HTTP port. */
export function createDeployOpsReleaseFeed({ loadRegistry, platform, target, reader }: {
  loadRegistry(): Promise<DeployOpsRegistry>;
  platform: string;
  target: string;
  /** The host's guarded reader handles credentials, response limits and redirects. */
  reader: DeployOpsReleaseReader;
}): ReleaseFeedPort {
  return {
    async latestRelease(_required, { signal }: SiteUpdateCallOptions = {}) {
      signal?.throwIfAborted();
      const registered = (await loadRegistry()).get(platform);
      // Resolve fresh so a disabled or replaced plugin cannot retain the old route.
      signal?.throwIfAborted();
      if (!registered?.module.latestRelease) throw new Error('The configured release feed is unavailable.');
      const release = await registered.module.latestRelease({ get: url => reader.get(url, { signal }) }, { target }, { signal });
      signal?.throwIfAborted();
      return release;
    },
  };
}
