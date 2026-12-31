/**
 * @module provider-tool-schema-merge
 * Merges the object alternatives of a tool's root schema into one field list. The result is what a
 * model is shown; the host still validates every call with the original schema.
 */

export type JsonRecord = Record<string, unknown>;

/** The fields one schema node, or a merge of nodes, asks for. */
export interface ObjectShape {
  readonly properties: ReadonlyMap<string, unknown>;
  readonly required: ReadonlySet<string>;
  readonly closed: boolean;
}

export interface MergeContext {
  readonly root: JsonRecord;
  readonly seen: ReadonlySet<object>;
  readonly depth: number;
}

const MAX_DEPTH = 32;
const EMPTY_SHAPE: ObjectShape = { properties: new Map(), required: new Set(), closed: false };

export function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Order-independent for object keys, so two spellings of one definition count as one. */
function sameSchema(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, node: unknown) => isRecord(node)
    ? Object.fromEntries(Object.entries(node).sort(([a], [b]) => (a < b ? -1 : 1)))
    : node) ?? 'undefined';
}

/** Follows a local JSON pointer; external and dangling references give `undefined`. */
export function resolvePointer({ ref, root }: { ref: unknown; root: JsonRecord }): unknown {
  if (ref === '#') return root;
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return undefined;
  return ref.slice(2).split('/').reduce<unknown>((node, raw) => {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    return typeof node === 'object' && node !== null && Object.hasOwn(node, key) ? (node as JsonRecord)[key] : undefined;
  }, root);
}

function isObjectBranch(value: unknown): value is JsonRecord {
  if (!isRecord(value)) return false;
  return value.type === undefined || [value.type].flat().some(type => String(type).toLowerCase() === 'object');
}

function ownShape(node: JsonRecord): ObjectShape {
  const required = Array.isArray(node.required) ? node.required.filter((key): key is string => typeof key === 'string') : [];
  return {
    properties: new Map(isRecord(node.properties) ? Object.entries(node.properties) : []),
    required: new Set(required),
    closed: node.additionalProperties === false,
  };
}

/** Both definitions apply to the same value. Compatible keywords fold into one object. */
function bothDefinitions(a: unknown, b: unknown): unknown {
  if (sameSchema(a, b) || b === true || sameSchema(b, {})) return a;
  if (a === true || sameSchema(a, {})) return b;
  if (isRecord(a) && isRecord(b) && Object.keys(a).every(key => !Object.hasOwn(b, key) || sameSchema(a[key], b[key]))) return { ...a, ...b };
  return { allOf: [a, b] };
}

function literalsOf(definition: unknown): readonly unknown[] | undefined {
  if (!isRecord(definition)) return undefined;
  if (Object.hasOwn(definition, 'const')) return [definition.const];
  return Array.isArray(definition.enum) ? definition.enum : undefined;
}

/** `{const:'a'}` and `{const:'b'}` read better to a model as one string enum than as a union. */
function mergedLiterals(definitions: readonly unknown[]): JsonRecord | undefined {
  const literals = definitions.map(literalsOf);
  const types = new Set(definitions.map(definition => (isRecord(definition) ? definition.type : undefined)));
  if (literals.some(values => values === undefined) || types.size !== 1) return undefined;
  const rest = Object.fromEntries(Object.entries(definitions[0] as JsonRecord).filter(([key]) => key !== 'const' && key !== 'enum'));
  return { ...rest, enum: [...new Set(literals.flatMap(values => values!))] };
}

/** Any one of the definitions may apply. Nested unions stay unions; only the root must not be one. */
function eitherDefinition(definitions: readonly unknown[]): unknown {
  const unique = [...new Map(definitions.map(definition => [stableJson(definition), definition])).values()];
  if (unique.length === 1) return unique[0];
  return mergedLiterals(unique) ?? { anyOf: unique };
}

function allShapes(a: ObjectShape, b: ObjectShape): ObjectShape {
  const properties = new Map(a.properties);
  for (const [name, definition] of b.properties) {
    properties.set(name, properties.has(name) ? bothDefinitions(properties.get(name), definition) : definition);
  }
  return { properties, required: new Set([...a.required, ...b.required]), closed: a.closed || b.closed };
}

/** A field is required only when every alternative requires it, and closed only when all are. */
function anyShape(shapes: readonly ObjectShape[]): ObjectShape {
  if (shapes.length === 0) return EMPTY_SHAPE;
  const names = new Set(shapes.flatMap(shape => [...shape.properties.keys()]));
  const properties = new Map([...names].map(name => [name,
    eitherDefinition(shapes.filter(shape => shape.properties.has(name)).map(shape => shape.properties.get(name)))]));
  const required = [...shapes[0]!.required].filter(key => shapes.every(shape => shape.required.has(key)));
  return { properties, required: new Set(required), closed: shapes.every(shape => shape.closed) };
}

export function unionMembers(node: JsonRecord, key: 'anyOf' | 'oneOf'): JsonRecord[] {
  const members = node[key];
  return Array.isArray(members) ? members.filter(isObjectBranch) : [];
}

/** `then`/`else` only add optional fields, as alternatives to each other. */
function conditionalShape(node: JsonRecord, context: MergeContext): ObjectShape {
  if (node.if === undefined) return EMPTY_SHAPE;
  return anyShape([node.then, node.else].map(branch => shapeOf(branch, context)));
}

function composedShapes(node: JsonRecord, context: MergeContext): ObjectShape[] {
  const conjuncts = Array.isArray(node.allOf) ? node.allOf.map(member => shapeOf(member, context)) : [];
  const unions = (['anyOf', 'oneOf'] as const)
    .map(key => anyShape(unionMembers(node, key).map(member => shapeOf(member, context))));
  const referenced = node.$ref === undefined ? [] : [shapeOf(resolvePointer({ ref: node.$ref, root: context.root }), context)];
  return [...referenced, ...conjuncts, ...unions, conditionalShape(node, context)];
}

/** The fields of one node with its `$ref`, `allOf` and unions merged in. Cycles add nothing. */
export function shapeOf(node: unknown, context: MergeContext): ObjectShape {
  if (!isRecord(node) || context.seen.has(node) || context.depth > MAX_DEPTH) return EMPTY_SHAPE;
  const child: MergeContext = { root: context.root, seen: new Set([...context.seen, node]), depth: context.depth + 1 };
  return composedShapes(node, child).reduce(allShapes, ownShape(node));
}
