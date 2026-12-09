import { Validator, type OutputUnit, type Schema } from '@cfworker/json-schema';
import { commandInputIssue, commandInputRecovery, commandValueAt, type CommandInputIssue, type ToolDescriptor } from '@jini-ai/core';
import { scopeNestedSchemaRefs } from './schema-ref-scope.js';

export interface CommandValidator {
  readonly descriptor: ToolDescriptor;
  readonly validate: (value: unknown) => readonly OutputUnit[];
}

export function compileCommandValidator(descriptor: ToolDescriptor): CommandValidator {
  const inputSchema = scopeNestedSchemaRefs({ schema: descriptor.inputSchema as Parameters<typeof scopeNestedSchemaRefs>[0]['schema'] });
  const compiled = new Validator(structuredClone(inputSchema) as Schema, '2020-12', false);
  return { descriptor, validate: value => compiled.validate(value).errors ?? [] };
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
  const example = descriptor.inputExample ?? {};
  const inputExample = command.validate(example).length ? undefined : example;
  return commandInputRecovery({ descriptor, inputExample,
    issues: fixes.length ? fixes : [commandInputIssue({ path: [], kind: 'invalid', schema: descriptor.inputSchema })] });
}
