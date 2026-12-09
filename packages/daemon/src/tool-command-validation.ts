import { fromJSONSchema, type ZodType } from 'zod';
import { commandInputIssue, commandInputRecovery, commandValueAt, type CommandInputRecovery, type ToolDescriptor } from '@jini-ai/core';
import { isNonArrayRecord } from '@jini-ai/core/records';

const validators = new WeakMap<object, ZodType | null>();

function commandValidator(schema: unknown): ZodType | null {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return null;
  if (validators.has(schema)) return validators.get(schema) ?? null;
  let validator: ZodType | null;
  try { validator = fromJSONSchema(schema as Parameters<typeof fromJSONSchema>[0]); }
  catch { validator = null; }
  validators.set(schema, validator);
  return validator;
}

export function supportsCommandValidation(descriptor: ToolDescriptor): boolean {
  return commandValidator(descriptor.inputSchema) !== null;
}

const GENERATED_EXAMPLE_NOTE = 'Example values illustrate the input shape. Replace placeholders with values from the current app.';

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
function exampleCandidate(value: unknown, root: unknown, depth = 0): unknown {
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
  if (Array.isArray(variants)) return next(variants[0]);
  if (Array.isArray(allOf)) return Object.assign(Object.create(null), ...allOf.map(next));
  return valueForType(Array.isArray(type) ? { ...schema, type: type[0] } : schema, next);
}

export function checkedCommandExample({ inputSchema, inputExample, usageNotes }: Pick<ToolDescriptor, 'inputSchema' | 'inputExample' | 'usageNotes'>): Pick<ToolDescriptor, 'inputExample' | 'usageNotes'> {
  const validator = commandValidator(inputSchema);
  const notes = usageNotes === undefined ? {} : { usageNotes };
  if (!validator) return notes;
  if (inputExample !== undefined) return validator.safeParse(inputExample).success ? { inputExample, ...notes } : notes;
  const candidate: unknown = validator.safeParse({}).success ? {} : exampleCandidate(inputSchema, inputSchema);
  if (!isNonArrayRecord({ value: candidate }) || !validator.safeParse(candidate).success) return notes;
  return { inputExample: candidate as NonNullable<ToolDescriptor['inputExample']>, usageNotes: usageNotes ?? GENERATED_EXAMPLE_NOTE };
}

/** Existing registrations may use an execution-only schema or their own validator. The public
 * JSON Schema path checks the normalized gateway arguments, not domain or dynamic permissions. */
export function rejectedCommandInput({ descriptor, input }: { descriptor: ToolDescriptor; input: unknown }): CommandInputRecovery | undefined {
  const schema = descriptor.inputSchema;
  const validator = commandValidator(schema);
  const result = validator?.safeParse(input);
  if (!validator || !result || result.success) return undefined;
  const issues = result.error.issues.flatMap(issue => {
    const path = issue.path.map(key => typeof key === 'number' ? key : String(key));
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map(key => commandInputIssue({ path: [...path, key], kind: 'unknown', schema }));
    }
    const kind = issue.code !== 'invalid_type' ? 'invalid' : commandValueAt({ value: input, path }) === undefined ? 'missing' : 'wrong_type';
    return [commandInputIssue({ path, kind, schema })];
  });
  const { inputExample, usageNotes } = checkedCommandExample(descriptor);
  return commandInputRecovery({ descriptor: { ...descriptor, ...(usageNotes === undefined ? {} : { usageNotes }) }, inputExample, issues });
}
