import type { ToolDescriptor } from '@jini-ai/core';
import { buildCommandRecovery, compileCommandValidator } from '@jini-ai/core/tool-command-validation';

type ExampleFields = Pick<ToolDescriptor, 'id' | 'inputSchema' | 'usageNotes'> & { inputExample?: ToolDescriptor['inputExample'] };

/** An informational catalog row has no input schema and can never be delegated as a command. */
export function checkedCommandExample({ inputExample: authored, ...descriptor }: ExampleFields): Pick<ToolDescriptor, 'inputExample' | 'usageNotes'> {
  if (descriptor.inputSchema == null) return descriptor.usageNotes === undefined ? {} : { usageNotes: descriptor.usageNotes };
  const { inputExample, usageNotes } = compileCommandValidator({ ...descriptor, ...(authored === undefined ? {} : { inputExample: authored }) }).descriptor;
  return { inputExample, ...(usageNotes === undefined ? {} : { usageNotes }) };
}

/** Existing registrations may use an execution-only schema or their own validator. The public
 * JSON Schema path checks the normalized gateway arguments, not domain or dynamic permissions. */
export function rejectedCommandInput({ descriptor, input }: { descriptor: ToolDescriptor; input: unknown }) {
  const command = compileCommandValidator(descriptor);
  const issues = command.validate(input);
  return issues.length ? buildCommandRecovery({ command, issues }) : undefined;
}
