import { commandValueAt } from './tool-command-contract.js';
import { orFallbackSync } from './errors/idioms.js';
import type { JsonValue } from './primitives/json.js';
import { isNonArrayRecord } from './records.js';

function record(value: unknown): Record<string, unknown> {
  const candidate = { value };
  return isNonArrayRecord(candidate) ? candidate.value : {};
}

const FORMAT_EXAMPLES: Readonly<Record<string, string>> = Object.freeze({
  'date-time': '2026-01-01T00:00:00Z', date: '2026-01-01',
});

function formatExample(format: unknown): string | undefined {
  return typeof format === 'string' && Object.hasOwn(FORMAT_EXAMPLES, format) ? FORMAT_EXAMPLES[format] : undefined;
}

/** Interpret only bounded, simple pattern shapes. Never execute an arbitrary pattern to generate strings. */
function patternExample({ pattern, size }: { pattern: string; size: number }): string | undefined {
  if (pattern.length > 256 || !pattern.startsWith('^') || !pattern.endsWith('$')) return undefined;
  const body = pattern.slice(1, -1);
  if (/^[\w:/-]+$/u.test(body)) return body;
  const match = /^([\w:/-]*)\[([\w-]+)\]([+*?]|\{[\d,]+\})?([\w:/-]*)$/u.exec(body);
  return match ? exampleCharacterClass({ match, size }) : undefined;
}

function exampleCharacterClass({ match, size }: { match: RegExpExecArray; size: number }): string | undefined {
  const [, prefix = '', alphabet = '', quantifier = '', suffix = ''] = match;
  const lower = /^\{(\d+)/u.exec(quantifier)?.[1];
  const sizeOfClass = Math.max(size - prefix.length - suffix.length, lower === undefined ? 1 : Number(lower));
  return sizeOfClass <= 128 ? `${prefix}${alphabet[0]!.repeat(sizeOfClass)}${suffix}` : undefined;
}

function exampleString(schema: Record<string, unknown>): string {
  const size = typeof schema.minLength === 'number' ? Math.min(schema.minLength, 128) : 1;
  const pattern = typeof schema.pattern === 'string' ? patternExample({ pattern: schema.pattern, size }) : undefined;
  const value = pattern ?? formatExample(schema.format) ?? 'example';
  return value.padEnd(size, 'x').slice(0, typeof schema.maxLength === 'number' ? schema.maxLength : undefined);
}

function declaredCandidate(schema: Record<string, unknown>): unknown {
  for (const key of ['const', 'examples', 'default', 'enum']) {
    const value = schema[key];
    const candidate = key === 'examples' || key === 'enum' ? commandValueAt({ value, path: [0] }) : value;
    if (candidate !== undefined) return candidate;
  }
  return undefined;
}

function exampleNumber({ minimum, maximum, exclusiveMinimum, exclusiveMaximum }: Record<string, unknown>): unknown {
  if (minimum !== undefined) return minimum;
  if (typeof exclusiveMinimum === 'number') return exclusiveMinimum + 1;
  if (maximum !== undefined) return maximum;
  return typeof exclusiveMaximum === 'number' ? exclusiveMaximum - 1 : 0;
}

const CONSEQUENTIAL_HINTS = Object.freeze([
  'amount', 'amounts', 'balance', 'bid', 'budget', 'cash', 'cent', 'cents', 'charge', 'cost', 'cpc', 'cpm', 'credit', 'currency', 'currencies',
  'deposit', 'discount', 'fee', 'fees', 'monetary', 'money', 'payment', 'payout', 'price', 'pricing', 'refund', 'revenue', 'salary', 'spend',
  'subtotal', 'tax', 'wage', 'usd', 'eur', 'gbp',
  'callback', 'domain', 'endpoint', 'hostname', 'href', 'ipv4', 'ipv6', 'iri', 'link', 'redirect', 'uri', 'url', 'urls', 'webhook', 'website',
  'email', 'guid', 'handle', 'id', 'ids', 'identifier', 'identifiers', 'idempotency', 'key', 'phone', 'recipient', 'ref', 'refs', 'reference',
  'sku', 'slug', 'to', 'uuid',
]);

function hasConsequentialHint(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return value.replace(/IDs\b/gu, 'Ids').replace(/([A-Z])([A-Z][a-z])/gu, '$1 $2').replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .toLowerCase().split(/[^a-z0-9]+/u).some(token => CONSEQUENTIAL_HINTS.includes(token));
}

function hasConsequentialPattern(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return /\b(?:https?\??|ftp|file|mailto|urn|attachment):/iu.test(value.replace(/\\/gu, ''))
    || (value.includes('{8}') && value.includes('{12}'));
}

function isConsequential({ schema, field }: { schema: Record<string, unknown>; field: string | undefined }): boolean {
  return field?.toLowerCase() === 'total' || typeof schema.obtainFrom === 'string' || hasConsequentialPattern(schema.pattern)
    || [field, schema.format].some(hasConsequentialHint);
}

type CandidatePath = readonly (string | number)[];
interface CandidateContext {
  readonly root: unknown;
  readonly depth: number;
  readonly path: CandidatePath;
  readonly consequential: boolean;
  readonly block: (path: CandidatePath) => void;
}
type ChildCandidate = (schema: unknown, slot?: string | number) => unknown;

function objectCandidate({ schema, next }: { schema: Record<string, unknown>; next: ChildCandidate }): unknown {
  const { properties, required } = schema;
  const entries = requiredNames(required).map(key => [key, next(commandValueAt({ value: properties, path: [key] }), key)] as const);
  // Keep unresolved required slots from becoming silent omissions after JSON serialization.
  if (entries.some(([, value]) => value === undefined)) return undefined;
  return Object.fromEntries(entries);
}

function arrayCandidate({ schema, next }: { schema: Record<string, unknown>; next: ChildCandidate }): unknown {
  const items = Array.from({ length: exampleArrayLength(schema.minItems) }, (_, index) => next(schema.items, index));
  return items.includes(undefined) ? undefined : items;
}

function scalarCandidate(schema: Record<string, unknown>): unknown {
  switch (schema.type) {
    case 'string': return exampleString(schema);
    case 'boolean': return false;
    case 'number':
    case 'integer': return exampleNumber(schema);
    case 'null': return null;
    default: return undefined;
  }
}

function valueForType({ schema, next, context }: { schema: Record<string, unknown>; next: ChildCandidate; context: CandidateContext }): unknown {
  const type = schema.type ?? (schema.properties === undefined ? undefined : 'object');
  if (type === 'object') return objectCandidate({ schema, next });
  if (type === 'array') return arrayCandidate({ schema, next });
  if (!context.consequential) return scalarCandidate(schema);
  context.block(context.path);
  return undefined;
}

const requiredNames = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];
const exampleArrayLength = (minItems: unknown): number => typeof minItems === 'number' ? Math.min(minItems, 8) : 0;

/** Descriptors can provide an example with the usual JSON Schema annotation. For simple
 * schemas without one, build a shape-only candidate. The owning validator must still accept it. */
function exampleCandidate(value: unknown, context: CandidateContext): unknown {
  if (context.depth > 12) return undefined;
  const schema = record(value);
  // An explicitly approved value illustrates the contract without inventing a transaction or target.
  const declared = declaredCandidate(schema);
  if (declared !== undefined) return declared;
  const slot = context.path.at(-1);
  const consequential = context.consequential || isConsequential({ schema, field: typeof slot === 'string' ? slot : undefined });
  return nestedCandidate({ schema, context: { ...context, consequential } });
}

/** An arm can constrain a property declared by the parent or a sibling. */
function allOfProperties(schema: Record<string, unknown>, arms: unknown[]): Record<string, unknown> {
  const properties: Record<string, unknown> = Object.assign(Object.create(null), record(schema.properties));
  for (const arm of arms) {
    for (const [key, property] of Object.entries(record(record(arm).properties))) {
      properties[key] = mergePropertySchema(properties[key], property);
    }
  }
  return properties;
}

function mergePropertySchema(previous: unknown, property: unknown): unknown {
  if (previous === false || property === false) return false;
  return previous === undefined ? property : { ...record(previous), ...record(property) };
}

function nestedCandidate({ schema, context }: { schema: Record<string, unknown>; context: CandidateContext }): unknown {
  const { type, $ref: reference, anyOf, oneOf, allOf } = schema;
  const next: ChildCandidate = (child, slot) => exampleCandidate(child, {
    ...context, path: slot === undefined ? context.path : [...context.path, slot], depth: context.depth + 1,
  });
  if (typeof reference === 'string' && reference.startsWith('#/')) {
    return next(commandValueAt({ value: context.root, path: reference.slice(2).split('/').map(key => key.replace(/~1/gu, '/').replace(/~0/gu, '~')) }));
  }
  const variants = Array.isArray(anyOf) ? anyOf : oneOf;
  if (Array.isArray(variants)) {
    const arm = record(variants[0]);
    return next({ ...schema, anyOf: undefined, oneOf: undefined, ...arm,
      properties: { ...record(schema.properties), ...record(arm.properties) },
      required: [...requiredNames(schema.required), ...requiredNames(arm.required)],
    });
  }
  if (Array.isArray(allOf) && allOf.length > 0) {
    const base = { ...schema, allOf: undefined, properties: allOfProperties(schema, allOf) };
    const parts = allOf.map(value => {
      const arm = record(value);
      return next({ ...base, ...arm, properties: base.properties,
        required: [...requiredNames(schema.required), ...requiredNames(arm.required)] });
    });
    if (parts.includes(undefined)) return undefined;
    return Object.assign(Object.create(null), ...parts);
  }
  return valueForType({ schema: Array.isArray(type) ? { ...schema, type: type[0] } : schema, next, context });
}

type ExampleValidator = { validate(value: unknown): { valid: boolean } };

function checkedWireCandidate({ value, validator }: { value: unknown; validator: ExampleValidator }): JsonValue | undefined {
  return orFallbackSync({ work: () => {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) return undefined;
    const wire = JSON.parse(encoded) as JsonValue;
    return validator.validate(wire).valid ? wire : undefined;
  }, fallback: undefined, step: 'validate example candidate' });
}

/** Builds only a candidate, so command inspection can distinguish synthesis from validation faults. */
export function generateExampleCandidate({ schema }: { schema: unknown }): { candidate: unknown; blockedField: CandidatePath | undefined } {
  let blockedField: CandidatePath | undefined;
  const block = (path: CandidatePath) => { blockedField ??= path; };
  const candidate = exampleCandidate(schema, { root: schema, depth: 0, path: [], consequential: false, block });
  return { candidate, blockedField };
}

/** A candidate is public only if the value as serialized satisfies the caller's schema. Generation fills
 * ordinary required fields only, never inventing money, URLs or IDs. Explicit schema values are allowed. */
export function validatedExampleCandidate({ schema, validator, preferred }: {
  schema: unknown; validator: ExampleValidator; preferred?: unknown;
}): JsonValue | undefined {
  const { examples } = record(schema);
  const authored = Array.isArray(examples) ? examples : [];
  for (const value of [preferred, ...authored]) {
    const checked = checkedWireCandidate({ value, validator });
    if (checked !== undefined) return checked;
  }
  return checkedWireCandidate({ value: generateExampleCandidate({ schema }).candidate, validator });
}
