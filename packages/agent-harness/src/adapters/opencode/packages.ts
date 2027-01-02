import { loadOptionalPeer } from '@jini-ai/core/optional-peer';

const feature = 'The OpenCode engine (needs @opencode-ai/sdk@1.19.6, @opencode-ai/plugin@1.19.6 and opencode-ai@1.19.6)';

/**
 * These packages install with the harness, but an app packer or a partial install can leave one out.
 * Every load goes through here so an absent one is named.
 * @throws An install message with the resolution error as `cause`.
 */
export function loadOpenCodePackage<T>(dependency: '@opencode-ai/sdk' | '@opencode-ai/plugin' | 'opencode-ai', load: () => T): T {
  return loadOptionalPeer({ feature, dependency, load });
}
