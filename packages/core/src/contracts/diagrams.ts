/** @agent-note Types, one validator and the provider ABI. What diagram providers implement; generic
 * over the host element type so this entry carries no DOM lib. */
import type { ResourceHandle, ResourceMountOptions, ResourcePort } from '../provider-entry.js';
export { resourcePort as diagramPort } from '../provider-entry.js';

/** Rank direction: `right` reads left-to-right, `down` top-to-bottom. */
export type DiagramDirection = 'right' | 'down';

/** One field line inside a node box (an ER column, a step detail). */
export interface DiagramRow {
  id: string;
  label: string;
  detail?: string | undefined;
  /** Short trailing text, e.g. a type (`uuid`) or a key marker (`PK`). */
  badge?: string | undefined;
}

export interface DiagramNode {
  id: string;
  title: string;
  subtitle?: string | undefined;
  rows?: DiagramRow[] | undefined;
  /** Icon name the provider may map to its own glyph set; unknown names draw nothing. */
  icon?: string | undefined;
  /** Absolute or data URL; providers that cannot load it keep the box. */
  imageUrl?: string | undefined;
  /** Opaque semantic tone (`info`, `warning`, `success`, …); the provider maps it to theme tokens. */
  tone?: string | undefined;
}

/** An edge between nodes, optionally anchored to a row inside either end. */
export interface DiagramEdge {
  id?: string | undefined;
  from: string;
  to: string;
  /** Row id of `from`; the edge leaves at that row's y instead of the box's middle. */
  fromRow?: string | undefined;
  /** Row id of `to`; the edge arrives at that row's y instead of the box's middle. */
  toRow?: string | undefined;
  label?: string | undefined;
  /** Defaults to `end` (an arrowhead at the target). */
  arrow?: 'none' | 'end' | 'both' | undefined;
  /** Defaults to `solid`. */
  style?: 'solid' | 'dashed' | undefined;
}

/**
 * Serializable, provider-neutral diagram specification. There is deliberately no cap on
 * nodes, edges or rows (owner rule 12-15): a 300-table ER map is a normal input, and
 * providers lay it out rather than refusing it.
 */
export interface DiagramSpec {
  direction?: DiagramDirection | undefined;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

/** One specific problem; `path` addresses the offending field, `message` names the bad id. */
export interface DiagramIssue {
  readonly path: string;
  readonly message: string;
}

/** CSS token names are common across providers; no library props cross this boundary. */
export interface DiagramTheme {
  readonly mode: 'light' | 'dark' | 'auto';
  readonly tokens?: Readonly<Record<string, string>> | undefined;
}
export interface DiagramRenderInput { readonly spec: DiagramSpec; readonly theme: DiagramTheme }
/** Reports errors occurring after mount returns (for example an asynchronous paint failure). */
export type DiagramMountOptions = Partial<ResourceMountOptions>;
export interface DiagramInstance extends ResourceHandle<DiagramRenderInput> {
  /** Hosts retain the fallback until an asynchronous first render completes. */
  readonly ready?: Promise<void>;
  update(input: DiagramRenderInput, options?: Record<string, never>): void | Promise<void>;
  destroy(input?: Record<string, never>, options?: Record<string, never>): void;
}
/** Applies the theme's tokens to the element a provider draws into; the host supplies it at mount. */
export type DiagramThemeApplier<E = unknown> = (input: { element: E; theme: DiagramTheme }, options?: Record<string, never>) => void;
interface DiagramMountInput<E> extends DiagramRenderInput {
  readonly element: E;
  readonly applyTheme: DiagramThemeApplier<E>;
}
export interface DiagramProvider<E = unknown> extends ResourcePort<DiagramMountInput<E>, DiagramRenderInput> {
  mount(input: DiagramMountInput<E>, options?: DiagramMountOptions): DiagramInstance;
}
export interface DiagramProviderEntry<E = unknown> {
  readonly id: string;
  readonly kinds: readonly string[];
  readonly enabled: boolean;
  /** Optional stricter admission; a provider that cannot draw a spec declines instead of failing. */
  readonly supports?: (input: { readonly spec: DiagramSpec }, options?: Record<string, never>) => boolean;
  load(input: Record<string, never>, options?: Record<string, never>): Promise<DiagramProvider<E>>;
}

function nodeIssues({ node }: { node: DiagramNode }): DiagramIssue[] {
  const issues: DiagramIssue[] = [];
  const rowIds = new Set<string>();
  for (const row of node.rows ?? []) {
    if (rowIds.has(row.id)) issues.push({ path: `nodes.${node.id}.rows.${row.id}`, message: `Row id "${row.id}" is used twice in node "${node.id}".` });
    rowIds.add(row.id);
  }
  return issues;
}

// Report a row mismatch only when its endpoint node and row reference are both present.
export function hasMissingDiagramRow(node: DiagramNode | undefined, rowId: string | undefined): boolean {
  if (!node || rowId === undefined) return false;
  const rowIds = new Set((node.rows ?? []).map(({ id }) => id));
  return !rowIds.has(rowId);
}

function edgeIssues({ edge, index, nodes }: { edge: DiagramEdge; index: number; nodes: ReadonlyMap<string, DiagramNode> }): DiagramIssue[] {
  const name = edge.id ?? `${edge.from}->${edge.to}`;
  const path = `edges.${edge.id ?? index}`;
  const source = nodes.get(edge.from);
  const target = nodes.get(edge.to);
  const issues: DiagramIssue[] = [];
  if (!source) issues.push({ path, message: `Edge "${name}" references unknown node "${edge.from}".` });
  if (!target) issues.push({ path, message: `Edge "${name}" references unknown node "${edge.to}".` });
  if (hasMissingDiagramRow(source, edge.fromRow)) {
    issues.push({ path, message: `Edge "${name}" fromRow "${edge.fromRow}" is not a row of node "${edge.from}".` });
  }
  if (hasMissingDiagramRow(target, edge.toRow)) {
    issues.push({ path, message: `Edge "${name}" toRow "${edge.toRow}" is not a row of node "${edge.to}".` });
  }
  return issues;
}

/**
 * Referential and identity checks for a diagram spec: duplicate node, edge and row ids, and
 * edges naming a node or row that does not exist. Every message names the bad id so an agent
 * can repair exactly that entry. No count caps (owner rule 12-15).
 * @complexity O(nodes + rows + edges) time, O(nodes + rows) space.
 * @example validateDiagramSpec({ spec }) // => []
 */
export function validateDiagramSpec(
  { spec }: { spec: DiagramSpec },
  _options: Record<string, never> = {},
): readonly DiagramIssue[] {
  const issues: DiagramIssue[] = [];
  const nodes = new Map<string, DiagramNode>();
  for (const node of spec.nodes) {
    if (nodes.has(node.id)) issues.push({ path: `nodes.${node.id}`, message: `Node id "${node.id}" is used twice.` });
    else nodes.set(node.id, node);
    issues.push(...nodeIssues({ node }));
  }
  const edgeIds = new Set<string>();
  spec.edges.forEach((edge, index) => {
    if (edge.id !== undefined) {
      if (edgeIds.has(edge.id)) issues.push({ path: `edges.${edge.id}`, message: `Edge id "${edge.id}" is used twice.` });
      edgeIds.add(edge.id);
    }
    issues.push(...edgeIssues({ edge, index, nodes }));
  });
  return issues;
}

/** The first specific problem, ready to show as an error message; `undefined` when the spec is valid. */
export function diagramSpecError(
  { spec }: { spec: DiagramSpec },
  _options: Record<string, never> = {},
): string | undefined {
  return validateDiagramSpec({ spec })[0]?.message;
}
