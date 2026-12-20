/** Capability ordering belongs to InteractiveUiRegistry, including framework-neutral entries. */
import { z } from 'zod/v3';
import { InteractiveUiRegistry } from '../interactive-ui/registry.js';
import type { InteractiveComponentManifest } from '../interactive-ui/types.js';
import { chartPort, type ChartKind, type ChartProvider, type ChartProviderEntry, type ChartSpec } from '@jini-ai/core/contracts/charts';
import { defineProviderEntry, providerEntryValidator, type ProviderEntry } from '@jini-ai/core/provider-entry';
import { createProviderRegistry, type RegisteredProvider } from '@jini-ai/core/provider-registry';
import { orderChartProviders } from './provider-order.js';

type ChartEntry = ProviderEntry<ChartProvider<HTMLElement>>;
export type RegisteredChartProvider = InteractiveComponentManifest & ChartEntry & Pick<ChartProviderEntry, 'label' | 'default'> & {
  readonly kinds: readonly ChartKind[];
  readonly enabled: boolean;
  readonly definition: RegisteredProvider<ChartEntry>;
};
export type ChartProviderRegistry = InteractiveUiRegistry<RegisteredChartProvider>;

/** Each kind has a distinct capability, so a pie-only provider can never satisfy a bar request. */
export function chartCapability({ kind }: { kind: ChartKind }, _options: Record<string, never> = {}): string {
  return `${kind}-chart`;
}

const contract = 'charts';

/** Dotted plugin ids and hyphenated names stay on the wire. The core registry rejects
 * collisions between their canonical forms instead of silently selecting a different plugin. */
function chartDefinition(source: ChartProviderEntry<HTMLElement>) {
  const id = source.id.replace(/[.-]/g, '_');
  const { enabled } = source;
  const kinds = Object.freeze([...source.kinds]);
  const supports = source.supports?.bind(source);
  const provider = defineProviderEntry<ChartProvider<HTMLElement>>({
    contract, port: chartPort, version: 1, credentialKeys: [],
    capabilities: kinds.map(kind => chartCapability({ kind })),
    supports(request) {
      if (!enabled || typeof request !== 'object' || request === null || !('spec' in request)) return false;
      const spec = request.spec as ChartSpec;
      return kinds.includes(spec?.kind) && (supports?.({ spec }) ?? true);
    },
    load: () => source.load({}),
  });
  return { id, provider, kinds };
}

/** Register lazy resources once, then expose the snapshot under existing UI ids. */
export function createChartProviderRegistry(
  { providers }: { providers: readonly ChartProviderEntry<HTMLElement>[] }, _options: Record<string, never> = {},
): ChartProviderRegistry {
  const registry = createProviderRegistry<ChartEntry>({ contract }, {
    validate: providerEntryValidator({ contract, port: chartPort }),
  });
  const entries = providers.map(source => {
    const { id, provider, kinds } = chartDefinition(source);
    registry.register({ definition: { id, provider } });
    const definition = registry.get({ id })!;
    return {
      ...definition.provider, definition, id: source.id, provider: source.id,
      kinds, enabled: source.enabled, propsSchema: z.object({}),
      // The resource definition holds invocation data. Keep authored UI metadata on the registry entry.
      ...(source.label !== undefined && { label: source.label }),
      ...(source.default !== undefined && { default: source.default }),
    };
  });
  return new InteractiveUiRegistry<RegisteredChartProvider>({ entries });
}

/** Apply the two explicit pins to the runtime registry's enabled capability matches. */
export function chartProvidersByKind(
  { registry, kind }: { registry: ChartProviderRegistry; kind: ChartKind },
  { provider, siteProvider }: { provider?: string | undefined; siteProvider?: string | undefined } = {},
): readonly RegisteredChartProvider[] {
  const candidates = registry.resolveByCapability({ capability: chartCapability({ kind }) }).filter((entry) => entry.enabled);
  return orderChartProviders({ candidates }, { provider, siteProvider });
}

/** Skip unsupported specs after ordering. The browser supplies the final core table when this
 * chain exhausts; provider capability declarations can include any non-empty kind.
 */
export function selectChartProviders(
  { registry, spec }: { registry: ChartProviderRegistry; spec: ChartSpec },
  { siteProvider }: { siteProvider?: string | undefined } = {},
): readonly RegisteredChartProvider[] {
  return chartProvidersByKind({ registry, kind: spec.kind }, { provider: spec.provider, siteProvider })
    .filter((entry) => entry.supports?.({ spec }) ?? true);
}
