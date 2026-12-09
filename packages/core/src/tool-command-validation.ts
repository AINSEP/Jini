import { commandInputIssue, commandInputRecovery, commandValueAt, type CommandInputIssue } from './tool-command-contract.js';
import type { ToolDescriptor } from './tool-registry.js';
import { scopeNestedSchemaRefs } from './tool-schema-refs.js';
import { validatedExampleCandidate } from './tool-command-examples.js';
import { isNonArrayRecord } from './records.js';

export { scopeNestedSchemaRefs } from './tool-schema-refs.js';
export { validatedExampleCandidate } from './tool-command-examples.js';

export interface OutputUnit {
  readonly keyword: string;
  readonly keywordLocation: string;
  readonly instanceLocation: string;
  readonly error: string;
}

export interface ToolSchemaValidator {
  validate(value: unknown): { readonly valid: boolean; readonly errors: readonly OutputUnit[] };
}

export type ToolSchemaCompiler = (schema: unknown) => ToolSchemaValidator;

type Example = NonNullable<ToolDescriptor['inputExample']>;
type SchemaDescriptor = Pick<ToolDescriptor, 'id' | 'inputSchema' | 'inputExample' | 'usageNotes' | 'unavailableReason'>;
type CheckedDescriptor<D> = D & { readonly inputSchema: unknown; readonly inputExample: Example };
const GENERATED_EXAMPLE_NOTE = 'Example values illustrate the input shape. Replace placeholders with values from the current app.';
export const EMPTY_COMMAND_INPUT_SCHEMA = Object.freeze({ type: 'object', properties: Object.freeze({}), additionalProperties: false } as const);

type CompiledSchema = { readonly validator: ToolSchemaValidator } | { readonly invalidData: boolean };
const validators = new WeakMap<object, CompiledSchema>();
// Each entry retains its key's descriptor type, recovered by the typed lookup below.
const prepared = new WeakMap<object, unknown>();
const authoredOnly = new WeakMap<object, unknown>();

export interface CommandValidator<D extends SchemaDescriptor = SchemaDescriptor> {
  readonly descriptor: CheckedDescriptor<D>;
  readonly validate: (value: unknown) => readonly OutputUnit[];
}

export type CommandInspection<D extends SchemaDescriptor = SchemaDescriptor> =
  | { readonly descriptor: CheckedDescriptor<D>; readonly command: CommandValidator<D> }
  | { readonly descriptor: Omit<D, 'inputExample'> & { readonly inputExample?: never; readonly unavailableReason: string }; readonly reason: string };

/** Compiled schemas are reused for each stable tool definition, as in the SDK provider. */
function compileSharedSchema(schema: unknown, compile: ToolSchemaCompiler): ToolSchemaValidator {
  const input = { value: schema };
  if (!isNonArrayRecord(input)) throw new Error('Expected one JSON command input schema.');
  const found = validators.get(input.value);
  const checked = found ?? compileSchema(input.value, compile);
  if (found === undefined) validators.set(input.value, checked);
  if ('validator' in checked) return checked.validator;
  throw checked.invalidData ? new TypeError('Invalid JSON Schema data.') : new Error('Invalid JSON Schema definition.');
}

function compileSchema(schema: object, compile: ToolSchemaCompiler): CompiledSchema {
  // A compiler may annotate its input. Always hand it a detached copy of the published schema.
  try { return { validator: compile(structuredClone(scopeNestedSchemaRefs({ schema }))) }; }
  catch (caught) { return { invalidData: caught instanceof TypeError }; }
}

function wireExample(value: unknown): Example | undefined {
  if (!isNonArrayRecord({ value })) return undefined;
  // Remove undefined and reject non-wire examples rather than validating a shape the model never sees.
  const serialized = JSON.stringify(value);
  const wire: unknown = serialized === undefined ? undefined : JSON.parse(serialized);
  return isNonArrayRecord({ value: wire }) ? wire as Example : undefined;
}

function exampleIssue(result: ReturnType<ToolSchemaValidator['validate']>, schema: unknown): string {
  const issue = commandIssues(result.errors, schema).find(candidate => candidate.path !== '');
  return issue ? `its input example does not match field ${JSON.stringify(issue.path)}` : 'its input example does not match the input schema';
}

function validateAuthoredExample(example: unknown, schema: unknown, validator: ToolSchemaValidator): Example | string {
  const wire = wireExample(example);
  if (wire === undefined) return 'its input example must be a JSON object';
  const result = validator.validate(wire);
  return result.valid ? wire : exampleIssue(result, schema);
}

function declaredExample(descriptor: SchemaDescriptor): unknown {
  if (descriptor.inputExample !== undefined) return descriptor.inputExample;
  const examples = commandValueAt({ value: descriptor.inputSchema, path: ['examples'] });
  return Array.isArray(examples) ? examples[0] : undefined;
}

function checkedExample<D extends SchemaDescriptor>(descriptor: D, validator: ToolSchemaValidator, generate: boolean): CheckedDescriptor<D> | string {
  const { inputSchema, usageNotes } = descriptor;
  const authored = declaredExample(descriptor);
  if (authored !== undefined) {
    const example = validateAuthoredExample(authored, inputSchema, validator);
    return typeof example === 'string' ? example : { ...descriptor, inputSchema, inputExample: example };
  }
  if (inputSchema === EMPTY_COMMAND_INPUT_SCHEMA && validator.validate({}).valid) return { ...descriptor, inputSchema, inputExample: {} };
  const example = generate ? wireExample(validatedExampleCandidate({ schema: inputSchema, validator })) : undefined;
  if (example === undefined) {
    const field = commandIssues(validator.validate({}).errors, inputSchema).find(issue => issue.path !== '');
    return field ? `it needs a valid input example for field ${JSON.stringify(field.path)}` : 'it needs a valid input example';
  }
  return { ...descriptor, inputSchema, inputExample: example, usageNotes: usageNotes ?? GENERATED_EXAMPLE_NOTE };
}

function unavailable<D extends SchemaDescriptor>(descriptor: D, issue: string, { completeReason = false } = {}): CommandInspection<D> {
  const { inputExample: _discarded, ...publicDescriptor } = descriptor;
  const reason = completeReason ? issue : `Command "${descriptor.id}" is unavailable because ${issue}.`;
  return { descriptor: { ...publicDescriptor, unavailableReason: reason }, reason };
}

/** Compiles and checks a command as one contract. Failure makes it unavailable, never unchecked. */
function prepareCommand<D extends SchemaDescriptor>(descriptor: D, compile: ToolSchemaCompiler, generate: boolean): CommandInspection<D> {
  if (descriptor.unavailableReason !== undefined) return unavailable(descriptor, descriptor.unavailableReason, { completeReason: true });
  const inputSchema = descriptor.inputSchema ?? EMPTY_COMMAND_INPUT_SCHEMA;
  const validator = compileSharedSchema(inputSchema, compile);
  const checked = checkedExample({ ...descriptor, inputSchema }, validator, generate);
  if (typeof checked === 'string') return unavailable(descriptor, checked);
  return { descriptor: checked, command: { descriptor: checked, validate(value: unknown) {
    const result = validator.validate(value);
    return result.valid ? [] : result.errors;
  } } };
}

/** All embeddings provide a compiler, but the same schema identity shares one compiled validator. */
export function createCommandValidation(compile: ToolSchemaCompiler) {
  function inspectCommand<D extends SchemaDescriptor>(descriptor: D, { generateExample = true }: { generateExample?: boolean } = {}): CommandInspection<D> {
    const cache = generateExample ? prepared : authoredOnly;
    const cached = cache.get(descriptor) as CommandInspection<D> | undefined;
    if (cached !== undefined) return cached;
    let inspection: CommandInspection<D>;
    try { inspection = prepareCommand(descriptor, compile, generateExample); }
    catch (error) { inspection = unavailable(descriptor, `its input schema cannot be checked (${error instanceof TypeError ? 'invalid schema data' : 'invalid schema definition'})`); }
    cache.set(descriptor, inspection);
    cache.set(inspection.descriptor, inspection);
    return inspection;
  }

  function compileCommandValidator<D extends SchemaDescriptor>(descriptor: D, options?: { generateExample?: boolean }): CommandValidator<D> {
    const inspection = inspectCommand(descriptor, options);
    if ('reason' in inspection) throw new Error(inspection.reason);
    return inspection.command;
  }

  /** Returns the cached validator, retaining structured field locations for recovery instructions. */
  const compileToolSchema = ({ schema }: { schema: unknown }) => compileSharedSchema(schema, compile);
  return { inspectCommand, compileCommandValidator, compileToolSchema };
}

function pointerPath(pointer: string): string[] {
  return pointer.split('/').slice(1).map(key => key.replace(/~1/gu, '/').replace(/~0/gu, '~'));
}

const branches: readonly string[] = ['properties', 'items', 'anyOf', 'oneOf', 'allOf', 'false', '$ref'];

function fieldIssue({ issue, schema }: { issue: OutputUnit; schema: unknown }): CommandInputIssue | undefined {
  if (branches.includes(issue.keyword)) return undefined;
  const path = pointerPath(issue.instanceLocation);
  const keywordPath = pointerPath(issue.keywordLocation).slice(0, -1);
  const parent = commandValueAt({ value: schema, path: keywordPath });
  const named = issue.error.match(/"(.*)"/su)?.[1];
  if (named !== undefined && issue.keyword === 'required') return commandInputIssue({ path: [...path, named], kind: 'missing', schema,
    fragment: commandValueAt({ value: parent, path: ['properties', named] }) });
  if (named !== undefined && issue.keyword === 'additionalProperties') {
    // The validator also emits this for known fields whose own schema rejected the value.
    if (commandValueAt({ value: parent, path: ['properties', named] }) !== undefined) return undefined;
    const additional = commandValueAt({ value: parent, path: ['additionalProperties'] });
    return commandInputIssue({ path: [...path, named], kind: additional === false ? 'unknown' : 'invalid', schema, fragment: additional });
  }
  const kind = issue.keyword === 'type' ? 'wrong_type' : 'invalid';
  return commandInputIssue({ path, kind, schema, fragment: parent });
}

function commandIssues(issues: readonly OutputUnit[], schema: unknown): CommandInputIssue[] {
  return issues.flatMap(issue => fieldIssue({ issue, schema }) ?? []);
}

export function buildCommandRecovery({ command, issues }: { command: CommandValidator; issues: readonly OutputUnit[] }) {
  const { descriptor } = command;
  const fixes = commandIssues(issues, descriptor.inputSchema);
  return commandInputRecovery({ descriptor, inputExample: descriptor.inputExample,
    issues: fixes.length ? fixes : [commandInputIssue({ path: [], kind: 'invalid', schema: descriptor.inputSchema })] });
}
