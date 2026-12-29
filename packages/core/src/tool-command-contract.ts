import { redactSecrets } from './redact.js';
import type { JsonValue } from './primitives/json.js';
import type { ToolDescriptor } from './tool-registry.js';

type Path = readonly (string | number)[];
type IssueKind = 'missing' | 'unknown' | 'wrong_type' | 'invalid';

export type CommandInputIssue = { path: string; kind: IssueKind; schema: JsonValue; expectedType?: string; receivedType?: string; rule?: string };
export type CommandInputRecovery = {
  stage: 'invalid_command_arguments';
  command: CommandInputDescription;
  issues: CommandInputIssue[];
  guidance?: string[];
};

type CommandInputDescription = {
  id: string;
  description: string;
  inputSchema: JsonValue;
  inputExample?: Readonly<Record<string, JsonValue>>;
  usageNotes?: string;
  readOnly?: boolean;
  sideEffects?: NonNullable<ToolDescriptor['sideEffects']>;
};

type CommandDescriptor = Pick<ToolDescriptor, keyof CommandInputDescription>;

function childAt(value: unknown, key: string | number): unknown {
  return value !== null && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string | number, unknown>)[key] : undefined;
}

export function commandValueAt({ value, path }: { value: unknown; path: Path }): unknown {
  return path.reduce<unknown>(childAt, value);
}

/** Project only discoverable metadata, never invocation-only schemas, policy or handler state. */
export function describeCommandInput({ descriptor, inputExample }: { descriptor: CommandDescriptor; inputExample?: CommandDescriptor['inputExample'] }): CommandInputDescription {
  const { id, description = '', inputSchema, usageNotes, readOnly, sideEffects } = descriptor;
  return { id, description, inputSchema: inputSchema as JsonValue,
    ...(inputExample === undefined ? {} : { inputExample }), ...(usageNotes === undefined ? {} : { usageNotes }),
    ...(readOnly === undefined ? {} : { readOnly }), ...(sideEffects === undefined ? {} : { sideEffects }) };
}

function schemaAt({ schema, path }: { schema: unknown; path: Path }): unknown {
  return path.reduce<unknown>((value, key) => {
    const properties = childAt(value, 'properties');
    return typeof key === 'number' && properties === undefined
      ? childAt(childAt(value, 'prefixItems'), key) ?? childAt(value, 'items')
      : childAt(properties, key) ?? childAt(value, 'additionalProperties');
  }, schema);
}

/** JSON Pointer paths are unambiguous even for literal dots, slashes and array indices. */
export function commandInputPath(path: Path): string {
  return path.map(key => `/${String(key).replace(/~/gu, '~0').replace(/\//gu, '~1')}`).join('');
}

/** What each schema keyword requires, worded around the schema's own limit. */
const RULES: ReadonlyMap<string, (limit: string) => string> = new Map<string, (limit: string) => string>([
  ['minimum', limit => `must be at least ${limit}`], ['maximum', limit => `must be at most ${limit}`],
  ['exclusiveMinimum', limit => `must be greater than ${limit}`], ['exclusiveMaximum', limit => `must be less than ${limit}`],
  ['multipleOf', limit => `must be a multiple of ${limit}`],
  ['minLength', limit => `needs a length of at least ${limit}`], ['maxLength', limit => `allows a length of at most ${limit}`],
  ['minItems', limit => `needs an item count of at least ${limit}`], ['maxItems', limit => `allows an item count of at most ${limit}`],
  ['minProperties', limit => `needs a property count of at least ${limit}`], ['maxProperties', limit => `allows a property count of at most ${limit}`],
  ['uniqueItems', () => 'must not repeat an item'],
  ['format', limit => `must use the format ${limit}`], ['pattern', limit => `must match the pattern ${limit}`],
  ['enum', limit => `must be one of ${limit}`], ['const', limit => `must equal ${limit}`],
]);

/** The failed rule in words, read only from the schema that declares it, never from the rejected value. */
export function commandInputRule({ keyword, schema }: { keyword: string; schema: unknown }): string | undefined {
  const limit = childAt(schema, keyword);
  const rule = RULES.get(keyword);
  if (rule === undefined || limit === undefined) return undefined;
  const text = JSON.stringify(limit);
  return rule(text.length > 200 ? `${text.slice(0, 200)}…` : text);
}

export function commandInputIssue({ path, kind, schema, fragment }: { path: Path; kind: IssueKind; schema: unknown; fragment?: unknown }): CommandInputIssue {
  const pointer = commandInputPath(path);
  const relevant = kind === 'unknown'
    ? { additionalProperties: childAt(schemaAt({ schema, path: path.slice(0, -1) }), 'additionalProperties') ?? false }
    : fragment ?? schemaAt({ schema, path }) ?? {};
  return { path: pointer, kind, schema: relevant as JsonValue };
}

function inputType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function safeIssue(issue: CommandInputIssue, input: unknown): CommandInputIssue {
  const path = issue.path.split('/').slice(1).map(key => key.replace(/~1/gu, '/').replace(/~0/gu, '~'));
  const expected = childAt(issue.schema, 'type');
  return {
    ...issue,
    // Unknown field names can be caller-supplied values. Mask opaque values in those paths.
    path: redactSecrets({ input: issue.path }, { policy: issue.kind === 'unknown' ? 'aggressive' : 'conservative', redactPii: false }).slice(0, 256),
    ...(typeof expected === 'string' ? { expectedType: issue.expectedType ?? expected } : {}),
    receivedType: inputType(commandValueAt({ value: input, path })),
  };
}

export function commandInputRecovery({ descriptor, inputExample, issues, input }: {
  descriptor: CommandDescriptor; inputExample?: CommandDescriptor['inputExample']; input?: unknown; issues: CommandInputIssue[];
}): CommandInputRecovery {
  return { stage: 'invalid_command_arguments', command: describeCommandInput({ descriptor, inputExample }),
    issues: issues.map(issue => safeIssue(issue, input)) };
}

function issueText({ path, kind, expectedType, receivedType, rule }: CommandInputIssue): string {
  const name = path === '' ? 'The input' : `Field ${JSON.stringify(path)}`;
  switch (kind) {
    case 'missing': return `Missing required field ${JSON.stringify(path)}.`;
    case 'unknown': return `${name} is not accepted.`;
    case 'wrong_type': return `${name} has the wrong type. Expected ${expectedType ?? 'the type declared in the schema'} and received ${receivedType ?? 'an unknown type'}.`;
    case 'invalid': return `${name} does not meet the input requirements${rule === undefined ? '' : `: it ${rule}`}.`;
  }
}

/** Names the first three bad fields and what is wrong with each, without their received values. */
export function commandIssueSummary({ issues }: { issues: readonly CommandInputIssue[] }): string {
  const named = issues.slice(0, 3).map(issueText).join(' ');
  return issues.length > 3 ? `${named} And ${issues.length - 3} more.` : named;
}

export function commandRecoveryText({ recovery }: { recovery: CommandInputRecovery }): string {
  const summary = recovery.issues.slice(0, 3).map(issueText).join(' ');
  return `[jini:invalid_command_arguments] Correct the nested input and retry. ${summary}\n${JSON.stringify(recovery)}`;
}

/** Accept only the Jini-owned recovery shape, not arbitrary error details. */
export function readCommandInputRecovery({ value }: { value: unknown }): CommandInputRecovery | undefined {
  const command = childAt(value, 'command');
  const issues = childAt(value, 'issues');
  return childAt(value, 'stage') === 'invalid_command_arguments' && typeof childAt(command, 'id') === 'string'
    && childAt(command, 'inputSchema') !== undefined && Array.isArray(issues) && issues.length > 0
    && issues.every(issue => typeof childAt(issue, 'path') === 'string' && typeof childAt(issue, 'kind') === 'string')
    ? value as CommandInputRecovery : undefined;
}
