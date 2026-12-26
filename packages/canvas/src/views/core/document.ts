import type { JsonValue } from '@jini-ai/protocol';
import type { Catalog } from '@jini-ai/protocol/a2ui';
import { z } from 'zod/v3';

export const CANVAS_ROOT = 'root';

export type CanvasJsonObject = Readonly<Record<string, JsonValue>>;

export interface CanvasNode {
  readonly id: string;
  readonly component: string;
  readonly label?: string | undefined;
  readonly props: CanvasJsonObject;
  readonly children?: readonly string[] | undefined;
}

export interface CanvasDocument {
  readonly version: 1;
  readonly catalogId: string;
  /** Host-assigned identity. Version 1 documents without this field use the legacy root. */
  readonly rootId?: string | undefined;
  readonly title: string;
  readonly nodes: readonly CanvasNode[];
  readonly dataModel?: CanvasJsonObject | undefined;
}

export function canvasRootId(document: CanvasDocument): string {
  return document.rootId ?? CANVAS_ROOT;
}

export interface CanvasChildSlot {
  /** Controlled wire keys, never editable as arbitrary props in the saved node. */
  readonly keys: readonly string[];
  readonly encode: (children: readonly CanvasNode[]) => CanvasJsonObject;
}

export interface CanvasCatalog {
  readonly runtime: Catalog;
  readonly childSlots?: ReadonlyMap<string, CanvasChildSlot>;
}

export type CanvasIssueCode =
  | 'invalid-document' | 'catalog-mismatch' | 'duplicate-id' | 'missing-root'
  | 'missing-child' | 'cycle' | 'multiple-parents' | 'unreachable-node' | 'tree-too-deep'
  | 'unknown-component' | 'invalid-child-slot' | 'invalid-props' | 'invalid-data-model'
  | 'conflict' | 'invalid-edit' | 'invalid-binding';

export interface CanvasIssue {
  readonly code: CanvasIssueCode;
  readonly nodeId?: string;
}

export interface CanvasFailure {
  readonly ok: false;
  readonly issue: CanvasIssue;
}

export type CanvasResult = CanvasFailure | { readonly ok: true; readonly document: CanvasDocument };

export function canvasFailure(code: CanvasIssueCode, nodeId?: string): CanvasFailure {
  return { ok: false, issue: nodeId === undefined ? { code } : { code, nodeId } };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isJsonValue(value: unknown, depth: number): value is JsonValue {
  // Snapshot inputs may be JS objects, not just JSON.parse output. Bound recursion even for cycles.
  if (depth > 48) return false;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return Array.from(value).every(item => isJsonValue(item, depth + 1));
  return isPlainObject(value) && Object.values(value).every(item => isJsonValue(item, depth + 1));
}

export function isCanvasJsonObject(value: unknown): value is CanvasJsonObject {
  return isPlainObject(value) && isJsonValue(value, 0);
}

const jsonObject = z.custom<CanvasJsonObject>(isCanvasJsonObject);
const id = z.string().min(1);
const documentSchema = z.object({
  version: z.literal(1), catalogId: id, rootId: id.optional(), title: z.string(),
  nodes: z.array(z.object({
    id, component: id, label: z.string().optional(), props: jsonObject,
    children: z.array(id).optional(),
  }).strict()).min(1).max(2_000),
  dataModel: jsonObject.optional(),
}).strict();

export function parseCanvasShape(value: unknown): CanvasResult {
  const parsed = documentSchema.safeParse(value);
  return parsed.success ? { ok: true, document: parsed.data } : canvasFailure('invalid-document');
}

/** Remap structural references before validating an imported legacy tree. Never take an occupied ID. */
export function normalizeCanvasRoot({ nodes, rootId }: {
  nodes: readonly CanvasNode[]; rootId: string;
}): readonly CanvasNode[] | null {
  if (!nodes.some(node => node.id === rootId)) return null;
  if (rootId === CANVAS_ROOT) return nodes;
  if (nodes.some(node => node.id === CANVAS_ROOT)) return null;
  const remap = (id: string): string => id === rootId ? CANVAS_ROOT : id;
  return nodes.map(node => ({
    ...node, id: remap(node.id), ...(node.children ? { children: node.children.map(remap) } : {}),
  }));
}
