import type { ConsentConfig } from '@jini-ai/core/contracts/site/cookie-consent';

/** For a stored policy: an automatic on/off follows the site's held items now; an owner's choice stands.
 * @example siteConsentEnabled({ config: published.config, hasHeldItems }) */
export function siteConsentEnabled({ config, hasHeldItems }: { config: Pick<ConsentConfig, 'enabled' | 'enabledSource'>; hasHeldItems: boolean }, _optional = {}): boolean {
  return config.enabledSource === 'default' ? hasHeldItems : config.enabled;
}
