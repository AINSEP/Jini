import { commandValueAt } from './tool-command-contract.js';
import { isNonArrayRecord } from './records.js';

function record(value: unknown): Record<string, unknown> {
  const candidate = { value };
  return isNonArrayRecord(candidate) ? candidate.value : {};
}

function exampleString(schema: Record<string, unknown>): string {
  const size = typeof schema.minLength === 'number' ? Math.min(schema.minLength, 128) : 1;
  const byFormat = new Map([['uuid', '00000000-0000-4000-8000-000000000000'], ['date-time', '2026-01-01T00:00:00Z'], ['date', '2026-01-01']]);
  const value = byFormat.get(String(schema.format)) ?? 'example';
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

function valueForType(schema: Record<string, unknown>, next: (child: unknown) => unknown): unknown {
  const { type, properties, required, minItems, items } = schema;
  switch (type ?? (properties === undefined ? undefined : 'object')) {
    case 'object': return Object.fromEntries(requiredNames(required).map(key => [key, next(commandValueAt({ value: properties, path: [key] }))]));
    case 'array': return Array.from({ length: exampleArrayLength(minItems) }, () => next(items));
    case 'string': return exampleString(schema);
    case 'boolean': return false;
    case 'number':
    case 'integer': return exampleNumber(schema);
    case 'null': return null;
    default: return undefined;
  }
}

const requiredNames = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];
const exampleArrayLength = (minItems: unknown): number => typeof minItems === 'number' ? Math.min(minItems, 8) : 0;

/** Legacy descriptors can provide an example with the usual JSON Schema annotation. For simple
 * schemas without one, build a shape-only candidate. The owning validator must still accept it. */
export function exampleCandidate(value: unknown, root: unknown, depth = 0): unknown {
  if (depth > 12) return undefined;
  const schema = record(value);
  const declared = declaredCandidate(schema);
  if (declared !== undefined) return declared;
  const { type, $ref: reference, anyOf, oneOf, allOf } = schema;
  const next = (child: unknown) => exampleCandidate(child, root, depth + 1);
  if (typeof reference === 'string' && reference.startsWith('#/')) {
    return next(commandValueAt({ value: root, path: reference.slice(2).split('/').map(key => key.replace(/~1/gu, '/').replace(/~0/gu, '~')) }));
  }
  const variants = Array.isArray(anyOf) ? anyOf : oneOf;
  if (Array.isArray(variants)) {
    const arm = record(variants[0]);
    return next({ ...schema, anyOf: undefined, oneOf: undefined, ...arm,
      properties: { ...record(schema.properties), ...record(arm.properties) },
      required: [...requiredNames(schema.required), ...requiredNames(arm.required)],
    });
  }
  if (Array.isArray(allOf)) return Object.assign(Object.create(null), ...allOf.map(next));
  return valueForType(Array.isArray(type) ? { ...schema, type: type[0] } : schema, next);
}
