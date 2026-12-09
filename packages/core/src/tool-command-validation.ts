import { Validator, type OutputUnit, type Schema } from '@cfworker/json-schema';
import { commandInputIssue, commandInputRecovery, commandValueAt, type CommandInputIssue } from './tool-command-contract.js';
import type { ToolDescriptor } from './tool-registry.js';
import { scopeNestedSchemaRefs } from './tool-schema-refs.js';
import { exampleCandidate } from './tool-command-examples.js';
import { isNonArrayRecord } from './records.js';

export { scopeNestedSchemaRefs } from './tool-schema-refs.js';
export type { OutputUnit };

type Example = NonNullable<ToolDescriptor['inputExample']>;
type CheckedDescriptor = ToolDescriptor & { readonly inputExample: Example };
const GENERATED_EXAMPLE_NOTE = 'Example values illustrate the input shape. Replace placeholders with values from the current app.';

export function compileToolSchema({ schema, shortCircuit = false }: { schema: unknown; shortCircuit?: boolean }): Validator {
  return new Validator(structuredClone(scopeNestedSchemaRefs({ schema })) as Schema, '2020-12', shortCircuit);
}

const validators = new WeakMap<object, Validator>();
const prepared = new WeakMap<ToolDescriptor, CommandValidator>();

export interface CommandValidator {
  readonly descriptor: CheckedDescriptor;
  readonly validate: (value: unknown) => readonly OutputUnit[];
}

function getValidator({ id, inputSchema }: ToolDescriptor): Validator {
  const schema = { value: inputSchema };
  if (!isNonArrayRecord(schema)) throw new Error(`Command ${id} must have a published JSON input schema.`);
  const found = validators.get(schema.value);
  if (found) return found;
  const validator = compileToolSchema({ schema: schema.value });
  validators.set(schema.value, validator);
  return validator;
}

function validExample(value: unknown, validator: Validator): value is Example {
  if (!isNonArrayRecord({ value })) return false;
  // Remove undefined and reject non-wire examples rather than validating a shape the model never sees.
  const serialized = JSON.stringify(value);
  const wire: unknown = serialized === undefined ? undefined : JSON.parse(serialized);
  return isNonArrayRecord({ value: wire }) && validator.validate(wire).valid;
}

function checkedExample(descriptor: ToolDescriptor, validator: Validator, generate: boolean): CheckedDescriptor {
  const { id, inputExample, inputSchema, usageNotes } = descriptor;
  if (inputExample !== undefined) {
    if (!validExample(inputExample, validator)) throw new Error(`Command ${id} must have a valid input example.`);
    return { ...descriptor, inputExample: JSON.parse(JSON.stringify(inputExample)) as Example };
  }
  const annotations = commandValueAt({ value: inputSchema, path: ['examples'] });
  if (Array.isArray(annotations)) {
    const authored = annotations.find(value => validExample(value, validator));
    if (authored !== undefined) return { ...descriptor, inputExample: JSON.parse(JSON.stringify(authored)) as Example };
  }
  const candidate = generate && (validator.validate({}).valid ? {} : exampleCandidate(inputSchema, inputSchema));
  if (!validExample(candidate, validator)) throw new Error(`Command ${id} must have a valid input example.`);
  return { ...descriptor, inputExample: JSON.parse(JSON.stringify(candidate)) as Example, usageNotes: usageNotes ?? GENERATED_EXAMPLE_NOTE };
}

/** Compiles and checks a command as one contract. Failure makes it unavailable, never unchecked. */
export function compileCommandValidator(descriptor: ToolDescriptor, { generateExample = true }: { generateExample?: boolean } = {}): CommandValidator {
  if (generateExample) {
    const known = prepared.get(descriptor);
    if (known) return known;
  }
  const validator = getValidator(descriptor);
  const command = { descriptor: checkedExample(descriptor, validator, generateExample), validate(value: unknown): readonly OutputUnit[] {
    const result = validator.validate(value);
    return result.valid ? [] : result.errors;
  } };
  if (generateExample) prepared.set(descriptor, command);
  return command;
}

function pointerPath(pointer: string): string[] {
  return pointer.split('/').slice(1).map(key => key.replace(/~1/gu, '/').replace(/~0/gu, '~'));
}

const branches = new Set(['properties', 'items', 'anyOf', 'oneOf', 'allOf', 'false', '$ref']);

function fieldIssue({ issue, schema }: { issue: OutputUnit; schema: unknown }): CommandInputIssue | undefined {
  if (branches.has(issue.keyword)) return undefined;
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

export function buildCommandRecovery({ command, issues }: { command: CommandValidator; issues: readonly OutputUnit[] }) {
  const { descriptor } = command;
  const fixes = issues.flatMap(issue => fieldIssue({ issue, schema: descriptor.inputSchema }) ?? []);
  return commandInputRecovery({ descriptor, inputExample: descriptor.inputExample,
    issues: fixes.length ? fixes : [commandInputIssue({ path: [], kind: 'invalid', schema: descriptor.inputSchema })] });
}
