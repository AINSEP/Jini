import { getAtPointer, parsePointerTokens, setAtPointer } from '@jini-ai/protocol/a2ui';
import { z } from 'zod/v3';
import {
  canvasFailure, canvasRootId, isCanvasJsonObject,
  type CanvasCatalog, type CanvasDocument, type CanvasFailure, type CanvasNode, type CanvasResult,
} from './document.js';
import { equalValue, rebaseCanvas } from './rebase-canvas.js';
import { validateCanvas } from './validate.js';

const pointer = z.string().max(1024).regex(/^\/(?:[^~]|~[01])*$/);
const bindingSchema = z.object({
  nodeId: z.string().min(1),
  property: pointer.refine(value => value !== '/' && !value.includes('//') && !value.endsWith('/')),
  path: pointer,
  approvalId: z.string().min(1),
}).strict();
const bindingsSchema = z.array(bindingSchema).max(2000);

/** A host-approved binding from a node's props pointer to a pointer in its scoped model. */
export type CustomViewBinding = Readonly<z.infer<typeof bindingSchema>>;

function hasInlineBinding(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasInlineBinding);
  if (value === null || typeof value !== 'object') return false;
  const entries = Object.entries(value);
  if (entries.length === 1 && entries[0]?.[0] === 'path') return typeof entries[0][1] === 'string';
  return entries.some(([, child]) => hasInlineBinding(child));
}

function validateStructure(value: unknown, rootId: string, catalog: CanvasCatalog): CanvasResult {
  const result = validateCanvas({ value, catalog });
  if (!result.ok) return result;
  const { document } = result;
  if (canvasRootId(document) !== rootId || document.dataModel !== undefined) return canvasFailure('invalid-document');
  const inline = document.nodes.find(node => hasInlineBinding(node.props));
  return inline ? canvasFailure('invalid-binding', inline.id) : result;
}

function applyBinding(node: CanvasNode, binding: CustomViewBinding): CanvasNode | undefined {
  const target = getAtPointer({ doc: node.props, pointer: binding.property });
  if (!target.found) return undefined;
  const props = setAtPointer({ doc: node.props, pointer: binding.property, value: { path: binding.path } });
  return isCanvasJsonObject(props) ? { ...node, props } : undefined;
}

function materialize(document: CanvasDocument, bindings: readonly CustomViewBinding[]): CanvasResult {
  const nodes = new Map(document.nodes.map(node => [node.id, node]));
  const targets = new Map<string, Set<string>>();
  for (const binding of bindings) {
    const node = nodes.get(binding.nodeId);
    const seen = targets.get(binding.nodeId) ?? new Set<string>();
    const target = binding.property;
    if ([...seen].some(other => target === other || target.startsWith(other + '/') || other.startsWith(target + '/'))) {
      return canvasFailure('invalid-binding', binding.nodeId);
    }
    const updated = node && applyBinding(node, binding);
    if (!updated) return canvasFailure('invalid-binding', binding.nodeId);
    nodes.set(updated.id, updated);
    seen.add(target);
    targets.set(binding.nodeId, seen);
  }
  return { ok: true, document: { ...document, nodes: [...nodes.values()] } };
}

interface ViewInput {
  readonly value: unknown;
  readonly rootId: string;
  readonly bindings: readonly CustomViewBinding[];
  readonly catalog: CanvasCatalog;
}

/** Make a renderable snapshot. Persist the original structure and the host-approved bindings. */
export function materializeCustomView({ value, rootId, bindings, catalog }: ViewInput): CanvasResult {
  const structure = validateStructure(value, rootId, catalog);
  if (!structure.ok) return structure;
  const parsed = bindingsSchema.safeParse(bindings);
  if (!parsed.success) return canvasFailure('invalid-binding');
  const rendered = materialize(structure.document, parsed.data);
  if (!rendered.ok) return rendered;
  const byNode = new Map<string, CustomViewBinding[]>();
  for (const binding of parsed.data) {
    const group = byNode.get(binding.nodeId) ?? [];
    group.push(binding);
    byNode.set(binding.nodeId, group);
  }
  // Some catalog schemas silently strip undeclared props. Verify the binding survives the renderer's parse.
  return validateCanvas({ value: rendered.document, catalog }, (nodeId, props) =>
    (byNode.get(nodeId) ?? []).every(binding =>
      equalValue(getAtPointer({ doc: props, pointer: binding.property }).value, { path: binding.path })));
}

function checkRetainedBindings(before: CanvasDocument, after: CanvasDocument,
  bindings: readonly CustomViewBinding[],
): CanvasFailure | undefined {
  const previous = new Map(before.nodes.map(node => [node.id, node]));
  const next = new Map(after.nodes.map(node => [node.id, node]));
  for (const binding of bindings) {
    const original = previous.get(binding.nodeId);
    const updated = next.get(binding.nodeId);
    // A changed containing property can move a nested target, even when the leaf has the same value.
    const [key] = parsePointerTokens({ pointer: binding.property }) as [string, ...string[]];
    if (!original || !updated || original.component !== updated.component ||
      !equalValue(original.props[key], updated.props[key])) return canvasFailure('conflict', binding.nodeId);
  }
  return undefined;
}

function rebaseStructure(view: CustomViewSnapshot, latestBase: CustomViewBase, catalog: CanvasCatalog): CanvasResult {
  for (const base of [view.base, latestBase]) {
    const validated = validateStructure(base.document, view.rootId, catalog);
    if (!validated.ok) return validated;
  }
  return rebaseCanvas({ base: view.base.document, local: view.document, remote: latestBase.document, catalog });
}

export interface CustomViewBase {
  readonly revision: string;
  readonly document: CanvasDocument;
}

export interface CustomViewSnapshot {
  readonly revision: string;
  readonly rootId: string;
  readonly base: CustomViewBase;
  readonly document: CanvasDocument;
  readonly bindings: readonly CustomViewBinding[];
}

export interface CustomViewKey {
  readonly scope: string;
  readonly id: string;
}

export interface CustomViewStore {
  /** Read the structure, binding sidecar and bases from one consistent snapshot in this scope. */
  load(input: CustomViewKey): Promise<{ readonly view: CustomViewSnapshot; readonly latestBase: CustomViewBase } | null>;
  /** Compare both revisions atomically. Approval edits advance the view revision too. Null means stale or missing. */
  save(input: CustomViewKey & {
    readonly expectedRevision: string;
    readonly expectedLatestBaseRevision: string;
    readonly document: CanvasDocument;
    readonly baseRevision: string;
  }): Promise<{ readonly revision: string } | null>;
}

type ViewWrite = CustomViewKey & { readonly expectedRevision: string };
type WriteResult = CanvasFailure | { readonly ok: true; readonly revision: string; readonly document: CanvasDocument } | null;

export function createCustomViews({ store, catalog }: { readonly store: CustomViewStore; readonly catalog: CanvasCatalog }) {
  async function write(input: ViewWrite, edit: { kind: 'rebase' } | { kind: 'update'; value: unknown }): Promise<WriteResult> {
    const key = { scope: input.scope, id: input.id };
    const snapshot = await store.load(key);
    if (!snapshot || snapshot.view.revision !== input.expectedRevision) return null;
    const { view, latestBase } = snapshot;
    const { rootId, bindings, document } = view;
    const current = materializeCustomView({ value: document, rootId, bindings, catalog });
    if (!current.ok) return current;
    const next = edit.kind === 'rebase'
      ? rebaseStructure(view, latestBase, catalog)
      : validateStructure(edit.value, rootId, catalog);
    if (!next.ok) return next;
    const conflict = checkRetainedBindings(document, next.document, bindings);
    if (conflict) return conflict;
    return save({ input, view, latestBase, catalog, store, edit: edit.kind, document: next.document });
  }
  return {
    async inspect(key: CustomViewKey) {
      const snapshot = await store.load(key);
      if (!snapshot) return null;
      const { view, latestBase } = snapshot;
      return { revision: view.revision, rootId: view.rootId, document: view.document,
        baseRevision: view.base.revision, latestBaseRevision: latestBase.revision };
    },
    update(input: ViewWrite & { readonly document: unknown }) {
      return write(input, { kind: 'update', value: input.document });
    },
    rebase(input: ViewWrite) {
      return write(input, { kind: 'rebase' });
    },
  };
}

async function save({ input, view, latestBase, catalog, store, edit, document }: {
  input: ViewWrite; view: CustomViewSnapshot; latestBase: CustomViewBase; catalog: CanvasCatalog;
  store: CustomViewStore; edit: 'rebase' | 'update'; document: CanvasDocument;
}): Promise<WriteResult> {
  const validated = materializeCustomView({ value: document, rootId: view.rootId, bindings: view.bindings, catalog });
  if (!validated.ok) return validated;
  const baseRevision = edit === 'rebase' ? latestBase.revision : view.base.revision;
  if (baseRevision === view.base.revision && equalValue(document, view.document)) {
    return { ok: true, revision: view.revision, document };
  }
  const persisted = await store.save({
    scope: input.scope, id: input.id, expectedRevision: input.expectedRevision,
    expectedLatestBaseRevision: latestBase.revision, document, baseRevision,
  });
  return persisted && { ok: true, revision: persisted.revision, document };
}
