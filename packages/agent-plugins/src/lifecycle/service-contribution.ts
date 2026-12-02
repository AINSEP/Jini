import { defineProviderContribution, type ProviderContributionDescriptor } from './provider-contribution.js';
import type { PluginContributionParseResult } from './contribution-types.js';

export type PluginServiceKind = 'channel' | 'feed-parser' | 'offline-schema-upgrade';
export interface PluginServiceScope { readonly workspaceId: string }

/** A service is a host capability, not a model-visible tool. The host selects its contract,
 * supplies its scope and validates the resulting adapter. Existing provider registries own
 * duplicate handling and existing executable contributions own activation, trust and containment.
 * Offline upgrades are explicit host invocations; loading never runs an upgrade.
 */
export function definePluginServiceContribution<D extends ProviderContributionDescriptor, T>(required: {
  readonly kind: PluginServiceKind;
  readonly scope: PluginServiceScope;
  readonly filename: string;
  readonly parse: (required: { raw: string }) => PluginContributionParseResult<D>;
  readonly validate: (required: { exported: unknown }) => T | string;
}, _optional: Record<string, never> = {}) {
  // Capture host identity once so later caller mutation cannot retarget a loaded adapter.
  const scope = Object.freeze({ workspaceId: required.scope.workspaceId });
  // Services consume the standard provider descriptor, even when an empty parser result
  // infers D as never. Loading one descriptor must still accept id/module/label.
  return defineProviderContribution<ProviderContributionDescriptor, T>({
    contract: required.kind, filename: required.filename, parse: required.parse,
    validate: ({ exported }) => {
      if (typeof exported !== 'object' || exported === null || !('create' in exported) || typeof exported.create !== 'function') {
        return 'its module must export a service factory';
      }
      try { return required.validate({ exported: exported.create({ scope }) }); }
      catch { return 'its service could not be created'; }
    },
  });
}
