import { commandInputIssue, commandInputRecovery, commandValueAt, type CommandInputIssue } from './tool-command-contract.js';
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
  const found = validators.get(input.value);
  const checked = found ?? compileSchema(input.value, compile);
  if (found === undefined) validators.set(input.value, checked);
  if ('validator' in checked) return checked.validator;
  throw checked.invalidData ? new TypeError('Invalid JSON Schema data.') : new Error('Invalid JSON Schema definition.');
}

function compileSchema(schema: Readonly<Record<string, unknown>>, compile: ToolSchemaCompiler): CompiledSchema {
  // A compiler may annotate its input. Always hand it a detached copy of the published schema.
  try { return { validator: compile(structuredClone(scopeNestedSchemaRefs({ schema: schemaWithoutExamples(schema) }))) }; }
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

function validateSchemaExamples(schema: Readonly<Record<string, unknown>>, validator: ToolSchemaValidator): readonly Example[] | string | undefined {
  if (!Object.hasOwn(schema, 'examples')) return undefined;
  const examples = schema.examples;
  if (!Array.isArray(examples)) return 'schema examples must be an array';
  const checked: Example[] = [];
  for (const example of examples) {
    const result = validateAuthoredExample(example, schema, validator);
    if (typeof result === 'string') return result;
    checked.push(result);
  }
  return checked;
}

function authoredExample(descriptor: Pick<SchemaDescriptor, 'inputSchema' | 'inputExample'>, validator: ToolSchemaValidator,
  schemaExample: Example | undefined): ExampleCheck {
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
  const inputSchema = descriptor.inputSchema ?? EMPTY_COMMAND_INPUT_SCHEMA;
  let validator: ToolSchemaValidator;
  try { validator = compileSharedSchema(inputSchema, compile); }
  catch (error) { return unavailable(descriptor, `its input schema cannot be checked (${error instanceof TypeError ? 'invalid schema data' : 'invalid schema definition'})`); }
  const { published, schemaExample, schemaIssue } = schemaForPublication(inputSchema as Readonly<Record<string, unknown>>, validator);
  const authored = authoredExample(descriptor, validator, schemaExample);
  const issue = typeof authored === 'string' ? authored : schemaIssue;
  const contract = { ...withoutExample(descriptor), inputSchema: published } as CheckedDescriptor<D>;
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
  // An annotation cannot reach schema compilation or trigger its getter during a contract copy.
  const fields = Object.getOwnPropertyDescriptors(schema);
  Reflect.deleteProperty(fields, 'examples');
  const contract = Object.defineProperties({}, fields);
  schemaContracts.set(schema, contract);
  return contract;
}

function schemaForPublication(schema: Readonly<Record<string, unknown>>, validator: ToolSchemaValidator) {
  const contract = schemaWithoutExamples(schema);
  const examples = orFallbackSync({
    work: () => validateSchemaExamples(schema, validator), fallback: 'could not be read',
    step: 'Read optional schema examples',
  });
  // Keep only detached, checked annotations. Explicit inputExample does not vouch for a schema's list.
  const published = examples === undefined || typeof examples === 'string' ? contract : Object.defineProperty(
    Object.defineProperties({}, Object.getOwnPropertyDescriptors(contract)), 'examples', { value: examples, enumerable: true },
  );
  validators.set(published, { validator });
  return { published, schemaExample: typeof examples === 'string' ? undefined : examples?.[0],
    schemaIssue: typeof examples === 'string' ? examples : undefined };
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
  const { published: inputSchema, schemaExample, schemaIssue } = schemaForPublication(schema, validator);
  if (schemaIssue !== undefined) return { inputSchema, validator, exampleIssue: schemaIssue };
  return { inputSchema, validator, ...(schemaExample === undefined ? {} : { inputExample: schemaExample }) };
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
