import type { AgentToRendererMessage, WireComponent } from '@jini-ai/protocol/a2ui';
import { canvasChildSlot } from './child-slots.js';
import {
  canvasFailure, canvasRootId, isCanvasJsonObject, parseCanvasShape,
  type CanvasCatalog, type CanvasDocument, type CanvasFailure, type CanvasJsonObject, type CanvasNode, type CanvasResult,
} from './document.js';
import { indexCanvasTree } from './tree.js';

export type CanvasCompilation = CanvasFailure | {
  readonly ok: true;
  readonly document: CanvasDocument;
  readonly messages: readonly AgentToRendererMessage[];
};
interface ValidationInput { readonly value: unknown; readonly catalog: CanvasCatalog }

function hasReservedProps({ node, keys }: { node: CanvasNode; keys: readonly string[] }): boolean {
  // Registry schemas can accept extra keys. Keep React-only props out of the saved wire format.
  const reserved = ['id', 'component', 'key', 'ref', 'dangerouslySetInnerHTML', 'children', ...keys];
  return reserved.some(key => Object.hasOwn(node.props, key));
}

type ParsedPropsCheck = (nodeId: string, props: unknown) => boolean;

interface NodeInput {
  readonly node: CanvasNode;
  readonly nodes: ReadonlyMap<string, CanvasNode>;
  readonly catalog: CanvasCatalog;
}

function wireProps({ node, nodes, catalog }: NodeInput): CanvasJsonObject | undefined {
  const childIds = node.children ?? [];
  const slot = canvasChildSlot({ catalog, component: node.component });
  if (!slot && childIds.length) return undefined;
  if (hasReservedProps({ node, keys: slot?.keys ?? [] })) return undefined;
  // The tree index already proved every child reference exists.
  const childProps = slot?.encode(childIds.map(id => nodes.get(id)!));
  return { ...node.props, ...childProps };
}

function compileNode(input: NodeInput, checkProps?: ParsedPropsCheck): CanvasFailure | { readonly ok: true; readonly wire: WireComponent } {
  const { node, catalog } = input;
  const schema = catalog.runtime.components.get(node.component)?.propsSchema;
  if (!schema) return canvasFailure('unknown-component', node.id);
  const props = wireProps(input);
  if (!props) return canvasFailure('invalid-child-slot', node.id);
  const parsed = schema.safeParse(props);
  if (!parsed.success) return canvasFailure('invalid-props', node.id);
  if (checkProps && !checkProps(node.id, parsed.data)) return canvasFailure('invalid-binding', node.id);
  return { ok: true, wire: { ...props, id: node.id, component: node.component } };
}

function compileComponents({ value, catalog }: ValidationInput, checkProps?: ParsedPropsCheck): CanvasFailure | {
  readonly ok: true; readonly document: CanvasDocument; readonly components: WireComponent[];
} {
  const parsed = parseCanvasShape(value);
  if (!parsed.ok) return parsed;
  const { document } = parsed;
  if (document.catalogId !== catalog.runtime.catalogId) return canvasFailure('catalog-mismatch');
  const tree = indexCanvasTree(document.nodes, canvasRootId(document));
  if (!tree.ok) return tree;
  const components: WireComponent[] = [];
  for (const node of document.nodes) {
    const result = compileNode({ node, nodes: tree.nodes, catalog }, checkProps);
    if (!result.ok) return result;
    components.push(result.wire);
  }
  return { ok: true, document, components };
}

export function validateCanvas(input: ValidationInput, checkProps?: ParsedPropsCheck): CanvasResult {
  const result = compileComponents(input, checkProps);
  return result.ok ? { ok: true, document: result.document } : result;
}

export function compileCanvas({ value, catalog, surfaceId }: ValidationInput & { readonly surfaceId: string },
  { dataModel }: { readonly dataModel?: CanvasJsonObject } = {},
): CanvasCompilation {
  const result = compileComponents({ value, catalog });
  if (!result.ok) return result;
  const { document, components } = result;
  const model = dataModel === undefined ? document.dataModel : dataModel;
  const messages: AgentToRendererMessage[] = [
    { version: 'v1.0', createSurface: { surfaceId, catalogId: document.catalogId } },
    { version: 'v1.0', updateComponents: { surfaceId, components } },
  ];
  if (model !== undefined) {
    if (!isCanvasJsonObject(model)) return canvasFailure('invalid-data-model');
    messages.push({ version: 'v1.0', updateDataModel: { surfaceId, value: model } });
  }
  return { ok: true, document, messages };
}
