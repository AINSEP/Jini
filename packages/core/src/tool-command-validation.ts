import { commandInputIssue, commandInputRecovery, commandInputRule, commandValueAt, type CommandInputIssue } from './tool-command-contract.js';
import type { ToolDescriptor } from './tool-registry.js';
import { scopeNestedSchemaRefs } from './tool-schema-refs.js';
import { generateExampleCandidate } from './tool-command-examples.js';
import { isNonArrayRecord } from './records.js';
import { orFallbackSync } from './errors/idioms.js';
import { ignoredInputExample } from './primitives/tool-example-diagnostic.js';

export { scopeNestedSchemaRefs } from './tool-schema-refs.js';
export { validatedExampleCandidate } from './tool-command-examples.js';
export { ignoredInputExample } from './primitives/tool-example-diagnostic.js';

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
type CheckedDescriptor<D> = Omit<D, 'inputSchema' | 'inputExample'> & { readonly inputSchema: unknown } & Pick<SchemaDescriptor, 'inputExample'>;
const GENERATED_EXAMPLE_NOTE = 'Example values illustrate the input shape. Replace placeholders with values from the current app.';
export const EMPTY_COMMAND_INPUT_SCHEMA = Object.freeze({ type: 'object', properties: Object.freeze({}), additionalProperties: false } as const);

type CompiledSchema = { readonly validator: ToolSchemaValidator } | { readonly invalidData: boolean };
const validators = new WeakMap<object, CompiledSchema>();
const schemaContracts = new WeakMap<object, Readonly<Record<string, unknown>>>();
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
  | { readonly descriptor: CheckedDescriptor<D>; readonly command: CommandValidator<D>; readonly exampleDiagnostic?: string }
  | { readonly descriptor: Omit<D, 'inputExample'> & { readonly inputExample?: never; readonly unavailableReason: string }; readonly reason: string };

/** Compiled schemas are reused for each stable tool definition, as in the SDK provider. */
function compileSharedSchema(schema: unknown, compile: ToolSchemaCompiler): ToolSchemaValidator {
  const input = { value: schema };
  if (!isNonArrayRecord(input)) throw new Error('Expected one JSON command input schema.');
  const contract = schemaWithoutExamples(input.value);
  const found = validators.get(contract);
  const checked = found ?? compileSchema(contract, compile);
  if (found === undefined) validators.set(contract, checked);
  if ('validator' in checked) return checked.validator;
  throw checked.invalidData ? new TypeError('Invalid JSON Schema data.') : new Error('Invalid JSON Schema definition.');
}

function compileSchema(schema: Readonly<Record<string, unknown>>, compile: ToolSchemaCompiler): CompiledSchema {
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
  return issue ? `does not match field ${JSON.stringify(issue.path)}` : 'does not match the input schema';
}

function validateAuthoredExample(example: unknown, schema: unknown, validator: ToolSchemaValidator): Example | string {
  const wire = orFallbackSync<ExampleCheck>({
    work: () => wireExample(example),
    fallback: 'could not be read as JSON',
    step: 'serialize authored command example',
  });
  if (typeof wire === 'string') return wire;
  if (wire === undefined) return 'expected a JSON object';
  return orFallbackSync<Example | string>({
    work: () => {
      const result = validator.validate(wire);
      return result.valid ? wire : exampleIssue(result, schema);
    },
    fallback: 'input validator failed while checking the example',
    step: 'validate authored command example',
  });
}

function readSchemaExample(schema: Readonly<Record<string, unknown>>, validator: ToolSchemaValidator): ExampleCheck {
  return orFallbackSync<ExampleCheck>({
    work: () => {
      if (!Object.hasOwn(schema, 'examples')) return undefined;
      const examples = schema.examples;
      if (!Array.isArray(examples)) return 'schema examples must be an array';
      return examples.length === 0 ? undefined : validateAuthoredExample(examples[0], schema, validator);
    },
    fallback: 'could not be read',
    step: 'Read optional schema examples',
  });
}

function authoredExample(descriptor: Pick<SchemaDescriptor, 'inputSchema' | 'inputExample'>, validator: ToolSchemaValidator,
  schemaExample: ExampleCheck): ExampleCheck {
  return orFallbackSync({
    work: () => {
      const { inputSchema, inputExample } = descriptor;
      return inputExample === undefined ? schemaExample : validateAuthoredExample(inputExample, inputSchema, validator);
    },
    fallback: 'could not be read',
    step: 'read authored command example',
  });
}

function generatedExample(schema: unknown, validator: ToolSchemaValidator): Example | undefined {
  return orFallbackSync<Example | undefined>({
    work: () => {
      const { candidate, blockedField } = generateExampleCandidate({ schema });
      if (blockedField !== undefined) return undefined;
      const wire = wireExample(candidate);
      return wire !== undefined && validator.validate(wire).valid ? wire : undefined;
    },
    fallback: undefined,
    step: 'generate and validate optional command example',
  });
}

function generatedNotes(notes: string | undefined): string {
  if (!notes) return GENERATED_EXAMPLE_NOTE;
  return notes.includes(GENERATED_EXAMPLE_NOTE) ? notes : `${notes}\n\n${GENERATED_EXAMPLE_NOTE}`;
}

function derivedExample<D extends SchemaDescriptor>({ descriptor, inputExample, notes }: {
  descriptor: CheckedDescriptor<D>; inputExample: Example; notes: string | undefined;
}): CheckedDescriptor<D> {
  if (Object.keys(inputExample).length === 0) generatedEmptyNotes.set(inputExample, { authored: descriptor.usageNotes, generated: notes });
  return { ...descriptor, inputExample, ...(notes === undefined ? {} : { usageNotes: notes }) };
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

function withOptionalExample<D extends SchemaDescriptor>({ descriptor, validator, generate }: {
  descriptor: CheckedDescriptor<D>; validator: ToolSchemaValidator; generate: boolean;
}): CheckedDescriptor<D> {
  const { inputSchema, usageNotes } = descriptor;
  const noArguments = inputSchema === EMPTY_COMMAND_INPUT_SCHEMA;
  if (!generate && !noArguments) return descriptor;
  // A generator can abstain on URLs, identifiers, or money. Call validation still owns admission.
  const inputExample = generatedExample(inputSchema, validator);
  if (inputExample === undefined) return descriptor;
  return derivedExample<D>({ descriptor, inputExample, notes: noArguments ? usageNotes : generatedNotes(usageNotes) });
}

function withoutExample<D extends SchemaDescriptor>(descriptor: D): Omit<D, 'inputExample'> {
  // An unreadable example getter must not run again when copying the validated contract.
  const fields = Object.getOwnPropertyDescriptors(descriptor);
  Reflect.deleteProperty(fields, 'inputExample');
  return Object.defineProperties({}, fields) as Omit<D, 'inputExample'>;
}

function unavailable<D extends SchemaDescriptor>(descriptor: D, issue: string, { completeReason = false } = {}): CommandInspection<D> {
  const reason = completeReason ? issue : `Command "${descriptor.id}" is unavailable because ${issue}.`;
  return { descriptor: { ...withoutExample(descriptor), unavailableReason: reason }, reason };
}

/** Compiles and checks a command as one contract. Failure makes it unavailable, never unchecked.
 * Optional example generation is not part of that contract check. Neither is an authored example. */
function prepareCommand<D extends SchemaDescriptor>(descriptor: D, compile: ToolSchemaCompiler, options: Required<CommandValidationOptions>): CommandInspection<D> {
  if (descriptor.unavailableReason !== undefined) return unavailable(descriptor, descriptor.unavailableReason, { completeReason: true });
  const inputSchema = (descriptor.inputSchema ?? EMPTY_COMMAND_INPUT_SCHEMA) as Readonly<Record<string, unknown>>;
  let validator: ToolSchemaValidator;
  try { validator = compileSharedSchema(inputSchema, compile); }
  catch (error) { return unavailable(descriptor, `its input schema cannot be checked (${error instanceof TypeError ? 'invalid schema data' : 'invalid schema definition'})`); }
  const schemaExample = readSchemaExample(inputSchema, validator);
  const authored = authoredExample(descriptor, validator, schemaExample);
  const issue = typeof authored === 'string' ? authored : typeof schemaExample === 'string' ? schemaExample : undefined;
  const contract = { ...withoutExample(descriptor), inputSchema: schemaWithoutExamples(inputSchema) } as CheckedDescriptor<D>;
  const checked = checkedExampleView({ contract, authored, issue, validator, options });
  return { descriptor: checked, command: { descriptor: checked, validate(value: unknown) {
    const result = validator.validate(value);
    return result.valid ? [] : result.errors;
  } }, ...(issue === undefined ? {} : { exampleDiagnostic: ignoredInputExample({ id: descriptor.id, reason: issue }) }) };
}

function checkedExampleView<D extends SchemaDescriptor>({ contract, authored, issue, validator, options }: {
  contract: CheckedDescriptor<D>; authored: ExampleCheck; issue: string | undefined;
  validator: ToolSchemaValidator; options: Required<CommandValidationOptions>;
}): CheckedDescriptor<D> {
  if (typeof authored === 'object') return { ...contract, inputExample: authored };
  if (issue !== undefined) return contract;
  return withOptionalExample<D>({ descriptor: contract, validator, generate: options.generateExample });
}

function schemaWithoutExamples(schema: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  if (!Object.hasOwn(schema, 'examples')) return schema;
  const found = schemaContracts.get(schema);
  if (found !== undefined) return found;
  // Top-level examples belong to command discovery, not startup tool schemas.
  // An annotation cannot reach schema compilation or trigger its getter during a contract copy.
  const fields = Object.getOwnPropertyDescriptors(schema);
  Reflect.deleteProperty(fields, 'examples');
  const contract = Object.defineProperties({}, fields);
  schemaContracts.set(schema, contract);
  return contract;
}

type AuthoredInputInspection = {
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly inputExample?: Example;
  readonly validator: ToolSchemaValidator;
  readonly exampleIssue?: string;
} | { readonly reason: string };

/** Check the one example a caller may see against the schema actually published, never echoing a bad example. */
function inspectAuthoredInput(schema: Readonly<Record<string, unknown>>, compile: ToolSchemaCompiler): AuthoredInputInspection {
  let validator: ToolSchemaValidator;
  try {
    validator = compileSharedSchema(schema, compile);
  } catch (error) {
    return { reason: `its input schema is invalid (${error instanceof TypeError ? 'Invalid JSON Schema data.' : 'Invalid JSON Schema definition.'})` };
  }
  const inputSchema = schemaWithoutExamples(schema);
  const example = readSchemaExample(schema, validator);
  if (typeof example === 'string') return { inputSchema, validator, exampleIssue: example };
  return { inputSchema, validator, ...(example === undefined ? {} : { inputExample: example }) };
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

/** A value the field's own schema refused, with the failed rule when it is not the type. */
function valueIssue({ keyword, path, schema, parent }: { keyword: string; path: string[]; schema: unknown; parent: unknown }): CommandInputIssue {
  if (keyword === 'type') return commandInputIssue({ path, kind: 'wrong_type', schema, fragment: parent });
  const issue = commandInputIssue({ path, kind: 'invalid', schema, fragment: parent });
  const rule = commandInputRule({ keyword, schema: parent });
  return rule === undefined ? issue : { ...issue, rule };
}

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
  return valueIssue({ keyword: issue.keyword, path, schema, parent });
}

const schemaTypeNames: readonly string[] = ['array', 'boolean', 'integer', 'null', 'number', 'object', 'string'];

const validationHints: ReadonlyMap<string, string> = new Map([
  ['required', 'supply all required fields'],
  ['enum', 'choose a value allowed by the input schema'],
  ['const', 'supply the value specified by the input schema'],
  ['pattern', 'supply text matching the input schema pattern'],
  ['format', 'use the format declared by the input schema'],
]);

/** Render a structured issue using trusted schema constraints and fixed repair language. */
export function commandValidationHint({ issue, schema }: { issue: OutputUnit; schema: unknown }): string {
  const constraint = commandValueAt({ value: schema, path: pointerPath(issue.keywordLocation) });
  // Use only recognized JSON Schema type names so values from validator prose cannot leak.
  if (issue.keyword === 'type' && typeof constraint === 'string' && schemaTypeNames.includes(constraint)) {
    return `expected type ${constraint}`;
  }
  // Keep the numeric minimum actionable without repeating the invalid object.
  if (issue.keyword === 'minProperties' && typeof constraint === 'number' && Number.isSafeInteger(constraint)) {
    return `supply at least ${constraint} properties`;
  }
  return validationHints.get(issue.keyword) ?? 'match the declared input schema';
}

function commandIssues(issues: readonly OutputUnit[], schema: unknown): CommandInputIssue[] {
  return issues.flatMap(issue => fieldIssue({ issue, schema }) ?? []);
}

export function buildCommandRecovery({ command, issues, input }: { command: CommandValidator; issues: readonly OutputUnit[]; input?: unknown }) {
  const { descriptor } = command;
  const fixes = commandIssues(issues, descriptor.inputSchema);
  return commandInputRecovery({ descriptor, inputExample: descriptor.inputExample, input,
    issues: fixes.length ? fixes : [commandInputIssue({ path: [], kind: 'invalid', schema: descriptor.inputSchema })] });
}
