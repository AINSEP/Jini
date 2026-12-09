import { buildCommandRecovery, createCommandValidation, type CommandInspection } from '@jini-ai/core/tool-command-validation';
import { Validator, type Schema } from '@cfworker/json-schema';
import type { ToolExecutionResult } from './tool-executor-types.js';

export const { inspectCommand } = createCommandValidation(schema => new Validator(schema as Schema, '2020-12', false));

function validationFailure(executionId: string, error: string) {
  return { executionId, error, errorKind: 'validation', status: 'failed' } as const;
}

/** Existing registrations may use an execution-only schema or their own validator. The public
 * JSON Schema path checks the normalized gateway arguments, not domain or dynamic permissions. */
export function commandFailure({ executionId, commandContract, input, toolId, validateCommandInput }: {
  executionId: () => string; commandContract: CommandInspection | undefined; input: unknown; toolId: string; validateCommandInput: true | undefined;
}): ToolExecutionResult | undefined {
  if (commandContract === undefined) return validateCommandInput
    ? validationFailure(executionId(), `Command "${toolId}" is unavailable because its input contract was not registered.`) : undefined;
  if ('reason' in commandContract) return validationFailure(executionId(), commandContract.reason);
  const { command } = commandContract;
  const issues = command.validate(input);
  if (issues.length === 0) return undefined;
  const inputRecovery = buildCommandRecovery({ command, issues });
  return {
    ...validationFailure(executionId(), 'Invalid command arguments. Resend the corrected input shown in the command contract.'),
    failureStage: inputRecovery.stage, inputRecovery,
  };
}
