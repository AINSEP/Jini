import type { JsonValue } from './primitives/json.js';
import type { ToolDescriptor } from './tool-registry.js';

type Path = readonly (string | number)[];
type IssueKind = 'missing' | 'unknown' | 'wrong_type' | 'invalid';

export type CommandInputIssue = { path: string; kind: IssueKind; schema: JsonValue };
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

export function commandInputIssue({ path, kind, schema, fragment }: { path: Path; kind: IssueKind; schema: unknown; fragment?: unknown }): CommandInputIssue {
  const pointer = commandInputPath(path);
  const relevant = kind === 'unknown'
    ? { additionalProperties: childAt(schemaAt({ schema, path: path.slice(0, -1) }), 'additionalProperties') ?? false }
    : fragment ?? schemaAt({ schema, path }) ?? {};
  return { path: pointer, kind, schema: relevant as JsonValue };
}

export function commandInputRecovery({ descriptor, inputExample, issues }: {
  descriptor: CommandDescriptor; inputExample?: CommandDescriptor['inputExample']; issues: CommandInputIssue[];
}): CommandInputRecovery {
  return { stage: 'invalid_command_arguments', command: describeCommandInput({ descriptor, inputExample }), issues };
}

function issueText({ path, kind }: CommandInputIssue): string {
  const name = path === '' ? 'The input' : `Field ${JSON.stringify(path)}`;
  switch (kind) {
    case 'missing': return `Missing required field ${JSON.stringify(path)}.`;
    case 'unknown': return `${name} is not accepted.`;
    case 'wrong_type': return `${name} has the wrong type.`;
    case 'invalid': return `${name} does not meet the input requirements.`;
  }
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
