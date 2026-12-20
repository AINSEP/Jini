import { orderDiagramProviders, type DiagramProviderPins } from './provider-pins.js';
/** Capability storage for diagram providers, mirroring the chart provider registry. */
import { z } from 'zod/v3';
import { InteractiveUiRegistry } from '../interactive-ui/registry.js';
import type { InteractiveComponentManifest } from '../interactive-ui/types.js';
import { diagramPort, type DiagramProvider, type DiagramProviderEntry, type DiagramSpec } from '@jini-ai/core/contracts/diagrams';
import { defineProviderEntry, providerEntryValidator, type ProviderEntry } from '@jini-ai/core/provider-entry';
import { createProviderRegistry, type RegisteredProvider } from '@jini-ai/core/provider-registry';

export const DIAGRAM_CAPABILITY = 'diagram';

const contract = 'diagrams';

type DiagramEntry = ProviderEntry<DiagramProvider<HTMLElement>>;
export type RegisteredDiagramProvider = InteractiveComponentManifest & DiagramEntry & {
  readonly kinds: readonly string[];
  readonly enabled: boolean;
  readonly definition: RegisteredProvider<DiagramEntry>;
};
export type DiagramProviderRegistry = InteractiveUiRegistry<RegisteredDiagramProvider>;

/** Keep dotted and hyphenated ids on the wire. The core registry rejects collisions
 * between their canonical forms.
 */
function diagramDefinition(source: DiagramProviderEntry<HTMLElement>) {
  const id = source.id.replace(/[.-]/g, '_');
  const { enabled } = source;
  const kinds = Object.freeze([...source.kinds]);
  const supports = source.supports?.bind(source);
  const provider = defineProviderEntry<DiagramProvider<HTMLElement>>({
    contract, port: diagramPort, version: 1, credentialKeys: [],
    capabilities: [DIAGRAM_CAPABILITY],
    supports(request) {
      if (!enabled || typeof request !== 'object' || request === null || !('spec' in request)) return false;
      return supports?.({ spec: request.spec as DiagramSpec }) ?? true;
    },
    load: () => source.load({}),
  });
  return { id, provider, kinds, enabled };
}

/** Register providers in host-supplied order, reusing immutable replacement by id.
 * @example createDiagramProviderRegistry({ providers: admittedProviders })
 */
export function createDiagramProviderRegistry(
  { providers }: { providers: readonly DiagramProviderEntry<HTMLElement>[] }, _options: Record<string, never> = {},
): DiagramProviderRegistry {
  const registry = createProviderRegistry<DiagramEntry>({ contract }, {
    validate: providerEntryValidator({ contract, port: diagramPort }),
  });
  // Retain the last registration of each wire id at its last position, as the UI snapshot did.
  const lastPosition = new Map(providers.map(({ id }, index) => [id, index]));
  const entries = providers.filter(({ id }, index) => lastPosition.get(id) === index).map(source => {
    const { id, provider, kinds, enabled } = diagramDefinition(source);
    registry.register({ definition: { id, provider } });
    const definition = registry.get({ id })!;
    return {
      ...definition.provider, definition, id: source.id, provider: source.id,
      kinds, enabled, propsSchema: z.object({}),
    };
  });
  return new InteractiveUiRegistry<RegisteredDiagramProvider>({ entries });
}

type SupportFailure = (entry: RegisteredDiagramProvider, error: unknown) => void;

function supportsDiagram(entry: RegisteredDiagramProvider, spec: DiagramSpec, onSupportError: SupportFailure | undefined): boolean {
  try {
    return entry.supports?.({ spec }) ?? true;
  } catch (error) {
    // A failing callback only disqualifies its own provider.
    onSupportError?.(entry, error);
    return false;
  }
}

/** Enabled providers that can draw this spec, in pin order. The browser supplies the list fallback
 * when this chain exhausts. */
export function selectDiagramProviders(
  { registry, spec }: { registry: DiagramProviderRegistry; spec: DiagramSpec },
  { provider, siteProvider, onSupportError, excluded }: DiagramProviderPins & {
    onSupportError?: SupportFailure; excluded?: ReadonlySet<string>;
  } = {},
): readonly RegisteredDiagramProvider[] {
  const candidates = registry.resolveByCapability({ capability: DIAGRAM_CAPABILITY }).filter((entry) => entry.enabled && !excluded?.has(entry.id));
  return orderDiagramProviders(candidates, { provider, siteProvider }).filter((entry) => supportsDiagram(entry, spec, onSupportError));
}
