import { commandInputIssue, commandInputPath, commandInputRecovery, commandValueAt, type CommandInputIssue } from './tool-command-contract.js';
import type { ToolDescriptor } from './tool-registry.js';
import { scopeNestedSchemaRefs } from './tool-schema-refs.js';
import { generateExampleCandidate } from './tool-command-examples.js';
import { isNonArrayRecord } from './records.js';
import { orFallbackSync } from './errors/idioms.js';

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
type ExampleCheck = Example | string | undefined;
type SchemaDescriptor = Pick<ToolDescriptor, 'id' | 'inputSchema' | 'inputExample' | 'usageNotes' | 'unavailableReason'>;
type CheckedDescriptor<D> = D & { readonly inputSchema: unknown; readonly inputExample: Example };
const GENERATED_EXAMPLE_NOTE = 'Example values illustrate the input shape. Replace placeholders with values from the current app.';
export const EMPTY_COMMAND_INPUT_SCHEMA = Object.freeze({ type: 'object', properties: Object.freeze({}), additionalProperties: false } as const);

type CompiledSchema = { readonly validator: ToolSchemaValidator } | { readonly invalidData: boolean };
const validators = new WeakMap<object, CompiledSchema>();
const publishedSchemas = new WeakMap<object, Readonly<Record<string, unknown>>>();
// Each entry retains its key's descriptor type, recovered by the typed lookup below.
const prepared = new WeakMap<object, unknown>();
const authoredOnly = new WeakMap<object, unknown>();
// Shallow views may copy a descriptor. The example itself distinguishes an authored {} from ours.
const generatedEmptyNotes = new WeakMap<Example, { readonly authored: string | undefined; readonly generated: string | undefined }>();

export interface CommandValidationOptions {
  readonly generateExample?: boolean;
}

export interface CommandValidator<D extends SchemaDescriptor = SchemaDescriptor> {
  readonly descriptor: CheckedDescriptor<D>;
  readonly validate: (value: unknown) => readonly OutputUnit[];
}

export type CommandInspection<D extends SchemaDescriptor = SchemaDescriptor> =
  | { readonly descriptor: CheckedDescriptor<D>; readonly command: CommandValidator<D> }
  | { readonly descriptor: Omit<D, 'inputExample'> & { readonly inputExample?: never; readonly unavailableReason: string }; readonly reason: string };

/** Compiled schemas are reused for each stable tool definition, as in the SDK provider. */
function compileSharedSchema(schema: unknown, compile: ToolSchemaCompiler, source?: object): ToolSchemaValidator {
  const input = { value: schema };
  if (!isNonArrayRecord(input)) throw new Error('Expected one JSON command input schema.');
  const found = validators.get(input.value);
  const checked = found ?? compileSchema(source ?? input.value, compile);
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
  const wire = orFallbackSync<ExampleCheck>({
    work: () => wireExample(example),
    fallback: 'its input example could not be read as JSON',
    step: 'serialize authored command example',
  });
  if (typeof wire === 'string') return wire;
  if (wire === undefined) return 'its input example must be a JSON object';
  return orFallbackSync<Example | string>({
    work: () => {
      const result = validator.validate(wire);
      return result.valid ? wire : exampleIssue(result, schema);
    },
    fallback: 'its input validator failed while checking the authored example',
    step: 'validate authored command example',
  });
}

function validateSchemaExample(schema: unknown, validator: ToolSchemaValidator): ExampleCheck {
  const input = { value: schema };
  if (!isNonArrayRecord(input) || !Object.hasOwn(input.value, 'examples')) return undefined;
  const examples = input.value.examples;
  if (!Array.isArray(examples)) return 'its input schema examples must be an array';
  return examples.length === 0 ? undefined : validateAuthoredExample(examples[0], schema, validator);
}

function authoredExample({ inputSchema, inputExample }: Pick<SchemaDescriptor, 'inputSchema' | 'inputExample'>, validator: ToolSchemaValidator): ExampleCheck {
  return orFallbackSync<ExampleCheck>({
    work: () => inputExample === undefined ? validateSchemaExample(inputSchema, validator) : validateAuthoredExample(inputExample, inputSchema, validator),
    fallback: 'its authored input example could not be read',
    step: 'read authored command example',
  });
}

function missingExample(path: string): string {
  return path.length === 0 ? 'it needs a valid input example' : `it needs a valid input example for field ${JSON.stringify(path)}`;
}

function generatedWireExample(schema: unknown): ExampleCheck {
  const { candidate, blockedField } = generateExampleCandidate({ schema });
  if (blockedField === undefined) return wireExample(candidate);
  return missingExample(commandInputPath(blockedField));
}

function generatedExample(schema: unknown, validator: ToolSchemaValidator): ExampleCheck {
  const candidate = orFallbackSync<ExampleCheck>({
    work: () => generatedWireExample(schema),
    fallback: 'its input example could not be generated',
    step: 'generate command example',
  });
  if (typeof candidate === 'string' || candidate === undefined) return candidate;
  return orFallbackSync<ExampleCheck>({
    work: () => validator.validate(candidate).valid ? candidate : undefined,
    fallback: 'its input validator failed while checking a generated example',
    step: 'validate generated command example',
  });
}

function checkEmptyInput(schema: unknown, validator: ToolSchemaValidator): Example | string {
  return orFallbackSync<Example | string>({
    work: () => {
      const result = validator.validate({});
      if (schema === EMPTY_COMMAND_INPUT_SCHEMA && result.valid) return {};
      const field = commandIssues(result.errors, schema).find(issue => issue.path !== '');
      return missingExample(field?.path ?? '');
    },
    fallback: 'its input validator failed while checking empty input',
    step: 'probe empty command input',
  });
}

function generatedNotes(notes: string | undefined): string {
  if (!notes) return GENERATED_EXAMPLE_NOTE;
  return notes.includes(GENERATED_EXAMPLE_NOTE) ? notes : `${notes}\n\n${GENERATED_EXAMPLE_NOTE}`;
}

function derivedExample<D extends SchemaDescriptor>({ descriptor, inputSchema, inputExample, notes }: {
  descriptor: D; inputSchema: unknown; inputExample: Example; notes: string | undefined;
}): CheckedDescriptor<D> {
  if (Object.keys(inputExample).length === 0) generatedEmptyNotes.set(inputExample, { authored: descriptor.usageNotes, generated: notes });
  return { ...descriptor, inputSchema, inputExample, ...(notes === undefined ? {} : { usageNotes: notes }) };
}

/** Omit only a synthesized empty example from a discovery view. Recovery and authored metadata stay intact. */
export function compactCommandDescription<D extends SchemaDescriptor>({ descriptor }: { descriptor: D }):
  Omit<D, 'inputExample' | 'usageNotes'> & Pick<SchemaDescriptor, 'inputExample' | 'usageNotes'> {
  const { inputExample, usageNotes, ...rest } = descriptor;
  const origin = inputExample === undefined ? undefined : generatedEmptyNotes.get(inputExample);
  if (origin === undefined) return descriptor;
  const notes = usageNotes === origin.generated ? origin.authored : usageNotes;
  return { ...rest, ...(notes === undefined ? {} : { usageNotes: notes }) };
}

function checkedExample<D extends SchemaDescriptor>(descriptor: D, validator: ToolSchemaValidator, options: Required<CommandValidationOptions>): CheckedDescriptor<D> | string {
  const { inputSchema, usageNotes } = descriptor;
  const authored = authoredExample(descriptor, validator);
  if (typeof authored === 'string') return authored;
  if (authored !== undefined) return { ...descriptor, inputSchema, inputExample: authored };
  if (options.generateExample && inputSchema !== EMPTY_COMMAND_INPUT_SCHEMA) {
    const generated = generatedExample(inputSchema, validator);
    if (typeof generated === 'string') return generated;
    if (generated !== undefined) return derivedExample({ descriptor, inputSchema, inputExample: generated, notes: generatedNotes(usageNotes) });
  }
  const empty = checkEmptyInput(inputSchema, validator);
  return typeof empty === 'string' ? empty : derivedExample({ descriptor, inputSchema, inputExample: empty, notes: usageNotes });
}

function unavailable<D extends SchemaDescriptor>(descriptor: D, issue: string, { completeReason = false } = {}): CommandInspection<D> {
  const { inputExample: _discarded, ...publicDescriptor } = descriptor;
  const reason = completeReason ? issue : `Command "${descriptor.id}" is unavailable because ${issue}.`;
  return { descriptor: { ...publicDescriptor, unavailableReason: reason }, reason };
}

/** Compiles and checks a command as one contract. Failure makes it unavailable, never unchecked. */
function prepareCommand<D extends SchemaDescriptor>(descriptor: D, compile: ToolSchemaCompiler, options: Required<CommandValidationOptions>): CommandInspection<D> {
  if (descriptor.unavailableReason !== undefined) return unavailable(descriptor, descriptor.unavailableReason, { completeReason: true });
  const inputSchema = descriptor.inputSchema ?? EMPTY_COMMAND_INPUT_SCHEMA;
  let validator: ToolSchemaValidator;
  try { validator = compileSharedSchema(inputSchema, compile); }
  catch (error) { return unavailable(descriptor, `its input schema cannot be checked (${error instanceof TypeError ? 'invalid schema data' : 'invalid schema definition'})`); }
  const checked = checkedExample({ ...descriptor, inputSchema }, validator, options);
  if (typeof checked === 'string') return unavailable(descriptor, checked);
  return { descriptor: checked, command: { descriptor: checked, validate(value: unknown) {
    const result = validator.validate(value);
    return result.valid ? [] : result.errors;
  } } };
}

function publishedSchema(schema: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  if (!Object.hasOwn(schema, 'examples')) return schema;
  const found = publishedSchemas.get(schema);
  if (found !== undefined) return found;
  // Top-level examples belong to command discovery, not startup tool schemas.
  const published = Object.fromEntries(Object.keys(schema).filter(key => key !== 'examples').map(key => [key, schema[key]]));
  publishedSchemas.set(schema, published);
  return published;
}

type AuthoredInputInspection = {
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly inputExample?: Example;
  readonly validator: ToolSchemaValidator;
} | { readonly reason: string };

/** Check the one example a caller may see against the schema actually published, never echoing a bad example. */
function inspectAuthoredInput(schema: Readonly<Record<string, unknown>>, compile: ToolSchemaCompiler): AuthoredInputInspection {
  let inputSchema: Readonly<Record<string, unknown>>;
  let validator: ToolSchemaValidator;
  try {
    inputSchema = publishedSchema(schema);
    validator = compileSharedSchema(schema, compile, inputSchema);
  } catch (error) {
    return { reason: `its input schema is invalid (${error instanceof TypeError ? 'Invalid JSON Schema data.' : 'Invalid JSON Schema definition.'})` };
  }
  validators.set(inputSchema, { validator });
  const authored = authoredExample({ inputSchema: schema }, validator);
  if (typeof authored === 'string') return { reason: authored };
  return { inputSchema, validator, ...(authored === undefined ? {} : { inputExample: authored }) };
}

/** All embeddings provide a compiler, but the same schema identity shares one compiled validator. */
export function createCommandValidation(compile: ToolSchemaCompiler) {
  function inspectCommand<D extends SchemaDescriptor>(descriptor: D, { generateExample = true }: CommandValidationOptions = {}): CommandInspection<D> {
    const options = { generateExample };
    const cache = generateExample ? prepared : authoredOnly;
    const cached = cache.get(descriptor) as CommandInspection<D> | undefined;
    if (cached !== undefined) return cached;
    const inspection = orFallbackSync<CommandInspection<D> | undefined>({
      work: () => prepareCommand(descriptor, compile, options),
      fallback: undefined,
      step: 'inspect command metadata',
    }) ?? unavailable(descriptor, 'its command metadata could not be inspected');
    cache.set(descriptor, inspection);
    cache.set(inspection.descriptor, inspection);
    return inspection;
  }

  function compileCommandValidator<D extends SchemaDescriptor>(descriptor: D, options?: CommandValidationOptions): CommandValidator<D> {
    const inspection = inspectCommand(descriptor, options);
    if ('reason' in inspection) throw new Error(inspection.reason);
    return inspection.command;
  }

  /** Returns the cached validator, retaining structured field locations for recovery instructions. */
  const compileToolSchema = ({ schema }: { schema: unknown }) => compileSharedSchema(schema, compile);
  /** For manifest projection, publish the checked annotation as metadata without requiring generation. */
  const inspectAuthoredToolInput = ({ schema }: { schema: Readonly<Record<string, unknown>> }) => inspectAuthoredInput(schema, compile);
  return { inspectCommand, compileCommandValidator, compileToolSchema, inspectAuthoredToolInput };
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
