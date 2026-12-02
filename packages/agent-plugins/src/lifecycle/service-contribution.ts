import type { LoadedProviderContribution, ProviderContributionDescriptor } from './provider-contribution.js';
import { defineExecutablePluginContribution, type PluginContributionDefinition } from './contribution-loader.js';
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
  const { kind, filename } = required;
  const refusal = ({ plugin, descriptor, reason }: {
    plugin: { pluginId: string }; descriptor: ProviderContributionDescriptor; reason: string;
  }) => `${kind} provider '${String(descriptor.id)}' from '${plugin.pluginId}' was not loaded: ${reason}`;
  // Host service identities may contain hyphens. They are not model-visible tool/provider ids;
  // keep the core provider registry's stricter grammar and the shared executable import gates.
  const executable = defineExecutablePluginContribution<ProviderContributionDescriptor, T>({
    filename, contribution: `${kind} providers`, parse: input => {
      try { return required.parse(input); }
      catch { return { ok: false, reason: 'its parser failed' }; }
    },
    modulePath: ({ descriptor }) => descriptor.module, refusal,
    validate: ({ exported }) => {
      if (typeof exported !== 'object' || exported === null || !('create' in exported) || typeof exported.create !== 'function') {
        return 'its module must export a service factory';
      }
      try { return required.validate({ exported: exported.create({ scope }) }); }
      catch { return 'its service could not be created'; }
    },
  }, {
    onReadError: ({ plugin }) => [`${kind} providers from '${plugin.pluginId}' were not loaded: ${filename} could not be read`],
    importErrorReason: 'its module failed to load',
  });
  const definition: PluginContributionDefinition<ProviderContributionDescriptor, LoadedProviderContribution<T>> = {
    ...executable,
    load: async input => {
      try {
        const { descriptor, plugin } = input;
        if (typeof descriptor.id !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(descriptor.id)) {
          return refusal({ plugin, descriptor, reason: 'its service id must match ^[a-z][a-z0-9_-]{0,63}$' });
        }
        const loaded = await executable.load(input);
        if (typeof loaded === 'string') return loaded;
        return { contract: kind, pluginId: loaded.pluginId, definition: {
          id: descriptor.id, provider: loaded.module,
          ...(descriptor.label === undefined ? {} : { label: descriptor.label }),
        } };
      } catch { return `${kind} provider from '${input.plugin.pluginId}' was not loaded: its declaration could not be read`; }
    },
  };
  return definition;
}
