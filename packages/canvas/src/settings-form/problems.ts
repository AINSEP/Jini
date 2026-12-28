import { fitsShape, isRecord, readShape, type SchemaKind, type SchemaShape } from './schema-shape.js';
import type { JsonSchema, SchemaForNode, SchemaPath, SchemaProblem, SchemaTranslate } from './types.js';

interface Found { readonly code: string; readonly text: string; readonly limit?: number }
interface Walk {
  readonly root: JsonSchema;
  readonly schemaFor?: SchemaForNode | undefined;
  readonly translate: SchemaTranslate;
  readonly problems: SchemaProblem[];
}

const TYPE_TEXT: Readonly<Record<SchemaKind, string>> = {
  text: 'Enter text.', number: 'Enter a number.', mixed: 'Enter text or a number.', boolean: 'Choose on or off.', choice: 'Choose one of the listed values.',
  list: 'Enter a list.', map: 'Enter a group of values.', object: 'Enter a group of values.', json: 'Enter a value.',
};

type Rule = readonly [keyword: string, fails: (size: number, limit: number) => boolean, code: string, text: string];

const below = (size: number, limit: number): boolean => size < limit;
const above = (size: number, limit: number): boolean => size > limit;

const NUMBER_RULES: readonly Rule[] = [
  ['minimum', below, 'minimum', 'Must be at least {limit}.'],
  ['maximum', above, 'maximum', 'Must be at most {limit}.'],
  ['exclusiveMinimum', (size, limit) => size <= limit, 'exclusive_minimum', 'Must be more than {limit}.'],
  ['exclusiveMaximum', (size, limit) => size >= limit, 'exclusive_maximum', 'Must be less than {limit}.'],
];
const TEXT_RULES: readonly Rule[] = [
  ['minLength', below, 'min_length', 'Use at least {limit} characters.'],
  ['maxLength', above, 'max_length', 'Use at most {limit} characters.'],
];
const LIST_RULES: readonly Rule[] = [
  ['minItems', below, 'min_items', 'Add at least {limit} rows.'],
  ['maxItems', above, 'max_items', 'Keep at most {limit} rows.'],
];

function limits({ rules, size, schema }: { rules: readonly Rule[]; size: number; schema: JsonSchema }): Found[] {
  return rules.flatMap(([keyword, fails, code, text]) => {
    const limit = schema[keyword];
    return typeof limit === 'number' && fails(size, limit) ? [{ code, text, limit }] : [];
  });
}

/** A pattern this engine cannot compile is left to the host's own validation. */
function patternFails({ pattern, value }: { pattern: unknown; value: string }): boolean {
  if (typeof pattern !== 'string') return false;
  try { return !new RegExp(pattern).test(value); }
  catch { return false; }
}

function ownProblems({ value, shape }: { value: unknown; shape: SchemaShape }): Found[] {
  const { schema } = shape;
  if (typeof value === 'number') return limits({ rules: NUMBER_RULES, size: value, schema });
  if (Array.isArray(value)) return limits({ rules: LIST_RULES, size: value.length, schema });
  if (typeof value !== 'string') return [];
  const pattern = patternFails({ pattern: schema['pattern'], value }) ? [{ code: 'pattern', text: 'Does not match the required format.' }] : [];
  return [...limits({ rules: TEXT_RULES, size: value.length, schema }), ...pattern];
}

function report(walk: Walk, path: SchemaPath, { code, text, limit }: Found): void {
  walk.problems.push({ path, code, message: walk.translate(text).replace('{limit}', String(limit)) });
}

function visitChildren(walk: Walk, { value, shape, path }: { value: unknown; shape: SchemaShape; path: SchemaPath }): void {
  if (shape.kind === 'list') {
    (value as readonly unknown[]).forEach((item, index) =>
      visit(walk, { value: item, schema: shape.schema['items'], path: [...path, index], required: true }));
    return;
  }
  if (shape.kind === 'map') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      visit(walk, { value: item, schema: shape.schema['additionalProperties'], path: [...path, key], required: true });
    }
    return;
  }
  if (shape.kind !== 'object') return;
  const properties = shape.schema['properties'] as Record<string, unknown>;
  const required = Array.isArray(shape.schema['required']) ? shape.schema['required'] : [];
  for (const [key, schema] of Object.entries(properties)) {
    const item = (value as Record<string, unknown>)[key];
    visit(walk, { value: item, schema, path: [...path, key], required: required.includes(key) });
  }
}

/** What is wrong with the value as a whole: it is missing, or not the type the schema asks for. */
function wholeProblem({ value, required, shape }: { value: unknown; required: boolean; shape: SchemaShape }): Found | undefined {
  if (value === undefined) return required ? { code: 'required', text: 'This is required.' } : undefined;
  if (fitsShape({ value, shape })) return undefined;
  // An object where the property also admits one (a reference, say) is not a type mistake.
  return shape.objectForm && isRecord(value) ? undefined : { code: 'type', text: TYPE_TEXT[shape.kind] };
}

function visit(walk: Walk, node: { value: unknown; schema: unknown; path: SchemaPath; required: boolean }): void {
  const { value, path, required } = node;
  const own = isRecord(node.schema) ? node.schema : {};
  const replaced = walk.schemaFor?.({ path, schema: own, value });
  const inner = replaced ? { ...walk, root: replaced } : walk;
  const shape = readShape({ schema: replaced ?? own, root: inner.root });
  const whole = wholeProblem({ value, required, shape });
  if (whole) report(inner, path, whole);
  if (value === undefined || value === null || !fitsShape({ value, shape })) return;
  for (const found of ownProblems({ value, shape })) report(inner, path, found);
  visitChildren(inner, { value, shape, path });
}

/** Problems JSON Schema can express: required, type, choices, ranges, lengths, pattern and row counts.
 * Rules it cannot express belong to the host's own validation. */
export function schemaProblems(
  { schema, value }: { schema: JsonSchema; value: unknown },
  { translate = text => text, schemaFor }: { translate?: SchemaTranslate; schemaFor?: SchemaForNode | undefined } = {},
): readonly SchemaProblem[] {
  const walk: Walk = { root: schema, schemaFor, translate, problems: [] };
  visit(walk, { value, schema, path: [], required: true });
  return walk.problems;
}
