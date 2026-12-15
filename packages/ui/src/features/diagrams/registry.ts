/** Capability storage for diagram providers, mirroring the chart provider registry. */
import { z } from 'zod/v3';
import { InteractiveUiRegistry } from '../interactive-ui/registry.js';
import type { InteractiveComponentManifest } from '../interactive-ui/types.js';
import type { DiagramProviderEntry, DiagramSpec } from '@jini-ai/core/contracts/diagrams';

export const DIAGRAM_CAPABILITY = 'diagram';

export type RegisteredDiagramProvider = DiagramProviderEntry<HTMLElement> & InteractiveComponentManifest;
export type DiagramProviderRegistry = InteractiveUiRegistry<RegisteredDiagramProvider>;

/** Register providers in host-supplied order, reusing immutable replacement by id.
 * @example createDiagramProviderRegistry({ providers: admittedProviders })
 */
export function createDiagramProviderRegistry(
  { providers }: { providers: readonly DiagramProviderEntry<HTMLElement>[] }, _options: Record<string, never> = {},
): DiagramProviderRegistry {
  let registry = new InteractiveUiRegistry<RegisteredDiagramProvider>({ entries: [] });
  for (const provider of providers) {
    registry = registry.register({ entry: {
      ...provider, provider: provider.id, kinds: Object.freeze([...provider.kinds]),
      capabilities: [DIAGRAM_CAPABILITY], propsSchema: z.object({}),
    } });
  }
  return registry;
}

/** The explicit provider pin wins, then the site default, then registration order. */
function pinOrder({ candidates, provider, siteProvider }: {
  candidates: readonly RegisteredDiagramProvider[];
  provider: string | undefined; siteProvider: string | undefined;
}): readonly RegisteredDiagramProvider[] {
  const pinned = [provider, siteProvider]
    .filter((id): id is string => id !== undefined)
    .flatMap((id) => candidates.filter((entry) => entry.id === id));
  return [...new Set([...pinned, ...candidates])];
}

/** Enabled providers that can draw this spec, in pin order. The browser supplies the list fallback
 * when this chain exhausts. */
export function selectDiagramProviders(
  { registry, spec }: { registry: DiagramProviderRegistry; spec: DiagramSpec },
  { provider, siteProvider }: { provider?: string | undefined; siteProvider?: string | undefined } = {},
): readonly RegisteredDiagramProvider[] {
  const candidates = registry.resolveByCapability({ capability: DIAGRAM_CAPABILITY }).filter((entry) => entry.enabled);
  return pinOrder({ candidates, provider, siteProvider }).filter((entry) => entry.supports?.({ spec }) ?? true);
}
