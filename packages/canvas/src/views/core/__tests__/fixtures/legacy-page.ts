import { normalizeCanvasRoot, type CanvasDocument, type CanvasJsonObject, type CanvasNode } from '../../index.js';

interface LegacyPage {
  readonly spec: {
    readonly root: string;
    readonly title: string;
    readonly nodes: readonly {
      readonly id: string; readonly type: string; readonly text?: string;
      readonly children?: readonly string[];
    }[];
  };
  readonly bindings: readonly { readonly node: string; readonly slot: 'text'; readonly param: string }[];
  readonly params: CanvasJsonObject;
}

export const legacyPage: LegacyPage = {
  spec: {
    root: 'legacy-layout-id', title: 'Legacy page',
    nodes: [
      { id: 'legacy-layout-id', type: 'Stack', children: ['body-id', 'heading-id'] },
      { id: 'heading-id', type: 'Label', text: 'Fallback heading' },
      { id: 'body-id', type: 'Label', text: 'Legacy body' },
    ],
  },
  bindings: [{ node: 'heading-id', slot: 'text', param: 'heading' }],
  params: { heading: 'Today' },
};

function mapNode(node: LegacyPage['spec']['nodes'][number], bindings: LegacyPage['bindings']): CanvasNode {
  if (node.type === 'Stack') return { id: node.id, component: 'Column', props: {}, children: node.children };
  // Unknown types stay in the candidate so the catalog reports the original node instead of silently dropping it.
  if (node.type !== 'Label') return { id: node.id, component: node.type, props: {}, children: node.children };
  const binding = bindings.find(binding => binding.node === node.id && binding.slot === 'text');
  const text = binding ? { path: '/' + binding.param.replaceAll('~', '~0').replaceAll('/', '~1') } : node.text ?? '';
  return { id: node.id, component: 'Text', props: { text } };
}

/** Example host fixture only. Persisted legacy shapes are not part of the Canvas API. */
export function mapLegacyPage({ source, catalogId }: { source: LegacyPage; catalogId: string }): CanvasDocument | null {
  const nodes = normalizeCanvasRoot({ rootId: source.spec.root, nodes: source.spec.nodes.map(node => mapNode(node, source.bindings)) });
  return nodes && { version: 1, catalogId, title: source.spec.title, nodes, dataModel: source.params };
}
