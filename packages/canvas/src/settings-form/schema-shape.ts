import type { JsonSchema } from './types.js';

export type SchemaKind = 'text' | 'number' | 'boolean' | 'choice' | 'list' | 'object' | 'json';

export interface SchemaShape {
  readonly kind: SchemaKind;
  /** The branch the form draws, carrying the title, description and default of the whole property. */
  readonly schema: JsonSchema;
  /** The whole property with local references followed, for hosts and binding ports. */
  readonly source: JsonSchema;
  readonly nullable: boolean;
  /** The property also admits an object form (for example a reference) that the drawn control cannot show. */
  readonly objectForm: boolean;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pointerTarget({ root, ref }: { root: JsonSchema; ref: string }): unknown {
  let current: unknown = root;
  for (const token of ref.slice(2).split('/')) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** Follow local references. A cycle or a reference that leads nowhere reads as "any value". */
function deref({ schema, root }: { schema: unknown; root: JsonSchema }): JsonSchema {
  const seen = new Set<string>();
  let current: unknown = schema;
  while (isRecord(current) && typeof current['$ref'] === 'string') {
    const ref = current['$ref'];
    if (seen.has(ref) || !ref.startsWith('#/')) return {};
    seen.add(ref);
    current = pointerTarget({ root, ref });
  }
  return isRecord(current) ? current : {};
}

interface Narrowed { readonly schema: JsonSchema; readonly nullable: boolean; readonly objectForm: boolean }

function isObjectSchema(schema: JsonSchema): boolean {
  return schema['type'] === 'object';
}

/** One non-null branch is drawn directly. One non-object branch beside object forms is drawn too. */
function pickBranch(branches: readonly JsonSchema[]): Omit<Narrowed, 'nullable'> {
  if (branches.length === 1) return { schema: branches[0]!, objectForm: false };
  const plain = branches.filter(branch => !isObjectSchema(branch));
  if (plain.length === 1) return { schema: plain[0]!, objectForm: true };
  if (branches.every(branch => 'const' in branch)) return { schema: { enum: branches.map(branch => branch['const']) }, objectForm: false };
  return { schema: {}, objectForm: false };
}

function narrowUnion({ source, branches }: { source: JsonSchema; branches: readonly JsonSchema[] }): Narrowed {
  const rest = branches.filter(branch => branch['type'] !== 'null');
  const picked = pickBranch(rest);
  const { anyOf: _anyOf, oneOf: _oneOf, ...outer } = source;
  return { ...picked, schema: { ...picked.schema, ...outer }, nullable: rest.length < branches.length };
}

function narrowTypes(source: JsonSchema): Narrowed {
  const { type, enum: values } = source;
  if (Array.isArray(values) && values.includes(null)) {
    return { schema: { ...source, enum: values.filter(value => value !== null) }, nullable: true, objectForm: false };
  }
  if (!Array.isArray(type)) return { schema: source, nullable: false, objectForm: false };
  const rest = type.filter(item => item !== 'null');
  const schema = { ...source, type: rest.length === 1 ? rest[0] : undefined };
  return { schema, nullable: rest.length < type.length, objectForm: false };
}

const SCALARS: Readonly<Record<string, SchemaKind>> = { string: 'text', number: 'number', integer: 'number', boolean: 'boolean' };

/** Lists of values and of objects are drawn; a list of lists or of unknown items stays a JSON box. */
function listKind({ schema, root }: { schema: JsonSchema; root: JsonSchema }): SchemaKind {
  if (!isRecord(schema['items'])) return 'json';
  const item = readShape({ schema: schema['items'], root }).kind;
  return item === 'list' || item === 'json' ? 'json' : 'list';
}

function kindOf({ schema, root }: { schema: JsonSchema; root: JsonSchema }): SchemaKind {
  if (Array.isArray(schema['enum']) || 'const' in schema) return 'choice';
  const type = typeof schema['type'] === 'string' ? schema['type'] : '';
  if (type === 'array') return listKind({ schema, root });
  if (type === 'object') return isRecord(schema['properties']) ? 'object' : 'json';
  return SCALARS[type] ?? 'json';
}

export function readShape({ schema, root }: { schema: unknown; root: JsonSchema }): SchemaShape {
  const resolved = deref({ schema, root });
  const union = resolved['anyOf'] ?? resolved['oneOf'];
  const branches = Array.isArray(union) ? union.map(branch => deref({ schema: branch, root })) : undefined;
  const source = branches ? { ...resolved, [resolved['anyOf'] ? 'anyOf' : 'oneOf']: branches } : resolved;
  const narrowed = branches ? narrowUnion({ source, branches }) : narrowTypes(source);
  return { ...narrowed, source, kind: kindOf({ schema: narrowed.schema, root }) };
}

export function choicesOf(schema: JsonSchema): readonly unknown[] {
  return Array.isArray(schema['enum']) ? schema['enum'] : [schema['const']];
}

const MATCHERS: Readonly<Record<SchemaKind, (value: unknown, schema: JsonSchema) => boolean>> = {
  text: value => typeof value === 'string',
  number: value => typeof value === 'number',
  boolean: value => typeof value === 'boolean',
  choice: (value, schema) => choicesOf(schema).includes(value),
  list: value => Array.isArray(value),
  object: value => isRecord(value),
  json: () => true,
};

/** Whether the drawn control can show this value without losing any of it. */
export function fitsShape({ value, shape }: { value: unknown; shape: SchemaShape }): boolean {
  if (value === undefined) return true;
  if (value === null) return shape.nullable || shape.kind === 'json';
  return MATCHERS[shape.kind](value, shape.schema);
}
