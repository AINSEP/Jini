/** The one headless owner of the Diagram catalog entry. The browser registry attaches a component
 * to this exact entry; a server catalog serves it as it is. React-free and DOM-free. */
import type { InteractiveComponentManifest } from '../interactive-ui/types.js';
import { diagramComponentPropsSchema } from './contract.js';
import { orderDiagramProviders, type DiagramProviderPins } from './provider-pins.js';

/** The A2UI catalog component name an agent writes. */
export const DIAGRAM_COMPONENT_ID = 'Diagram';
/** Provider id the catalog reports when no admitted provider draws diagrams. */
export const DIAGRAM_LIST_PROVIDER = 'core.list';

/** What a catalog needs to know about an admitted provider: no code, no URLs. */
export interface DiagramCatalogProvider { readonly id: string }

function description({ providers }: { providers: readonly DiagramCatalogProvider[] }, _options: Record<string, never> = {}): string {
  const drawn = providers.length > 0
    ? `Drawn by ${providers.map(({ id }) => id).join(', ')}.`
    : 'No diagram provider is enabled, so the nodes and edges show as a list.';
  return 'A node-and-edge diagram for ER maps, flowcharts and journeys: { direction?: "right" | "down", '
    + 'nodes: [{ id, title, subtitle?, rows?: [{ id, label, detail?, badge? }], icon?, imageUrl?, tone? }], '
    + 'edges: [{ id?, from, to, fromRow?, toRow?, label?, arrow?: "none" | "end" | "both", style?: "solid" | "dashed" }] }. '
    + `fromRow/toRow anchor an edge at that row's y. ${drawn}`;
}

/**
 * Build the Diagram entry for the current admitted providers. It exists with zero providers so a
 * saved diagram still renders (as a list) in a host with no provider snapshot.
 * @complexity O(providers).
 * @example diagramCatalogManifests({ providers: [{ id: 'plugin.dagre' }] }, { siteProvider: 'plugin.dagre' })
 */
export function diagramCatalogManifests(
  { providers }: { providers: readonly DiagramCatalogProvider[] },
  pins: DiagramProviderPins = {},
): readonly InteractiveComponentManifest[] {
  const lastPosition = new Map(providers.map(({ id }, index) => [id, index]));
  const admitted = orderDiagramProviders(providers.filter(({ id }, index) => lastPosition.get(id) === index), pins);
  return [{
    id: DIAGRAM_COMPONENT_ID,
    provider: admitted[0]?.id ?? DIAGRAM_LIST_PROVIDER,
    capabilities: ['diagram', 'diagram-spec'],
    propsSchema: diagramComponentPropsSchema,
    description: description({ providers: admitted }),
  }];
}
