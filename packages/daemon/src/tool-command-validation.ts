import type { ToolDescriptor } from '@jini-ai/core';
import { buildCommandRecovery, createCommandValidation, type CommandValidator } from '@jini-ai/core/tool-command-validation';
import { Validator, type Schema } from '@cfworker/json-schema';

export const { inspectCommand } = createCommandValidation(schema => new Validator(schema as Schema, '2020-12', false));

type ExampleFields = Pick<ToolDescriptor, 'id' | 'inputSchema' | 'usageNotes'> & { inputExample?: ToolDescriptor['inputExample'] };

/** An informational catalog row has no input schema and can never be delegated as a command. */
export function checkedCommandExample({ inputExample: authored, ...descriptor }: ExampleFields): Pick<ToolDescriptor, 'inputExample' | 'usageNotes' | 'unavailableReason'> {
  if (descriptor.inputSchema == null) return descriptor.usageNotes === undefined ? {} : { usageNotes: descriptor.usageNotes };
  const inspected = inspectCommand({ ...descriptor, ...(authored === undefined ? {} : { inputExample: authored }) });
  const { inputExample, usageNotes } = inspected.descriptor;
  return { ...(inputExample === undefined ? {} : { inputExample }), ...(usageNotes === undefined ? {} : { usageNotes }),
    ...('reason' in inspected ? { unavailableReason: inspected.reason } : {}) };
}

/** Existing registrations may use an execution-only schema or their own validator. The public
 * JSON Schema path checks the normalized gateway arguments, not domain or dynamic permissions. */
export function rejectedCommandInput({ command, input }: { command: CommandValidator; input: unknown }) {
  const issues = command.validate(input);
  return issues.length ? buildCommandRecovery({ command, issues }) : undefined;
}
