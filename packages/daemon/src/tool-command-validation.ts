import { buildCommandRecovery, createCommandValidation, type CommandInspection } from '@jini-ai/core/tool-command-validation';
import { commandIssueSummary } from '@jini-ai/core';
import { Validator, type Schema } from '@cfworker/json-schema';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { sanitizeUntrustedText } from '@jini-ai/core/text';
import type { ToolExecutionResult } from './tool-executor-types.js';

export const { inspectCommand } = createCommandValidation(schema => new Validator(schema as Schema, '2020-12', false));

export function inspectRegisteredCommand<D extends Parameters<typeof inspectCommand>[0]>(descriptor: D): CommandInspection<D> {
  const { unavailableReason } = descriptor;
  // Strip only authored status so core still validates the input and checks the original example getter.
  if (unavailableReason === undefined) return inspectCommand(descriptor);
  const fields = Object.getOwnPropertyDescriptors(descriptor);
  Reflect.deleteProperty(fields, 'unavailableReason');
  const inspection = inspectCommand(Object.defineProperties({}, fields) as D);
  // Preserve the schema diagnostic when the contract cannot be checked.
  if ('reason' in inspection) return inspection;
  return { ...inspection, descriptor: { ...inspection.descriptor, unavailableReason } };
}

type ExampleReportInspection = {
  readonly descriptor: { readonly id: string };
  readonly reason?: string;
  readonly exampleDiagnostic?: string;
};

const reportedExamples = new WeakSet<ExampleReportInspection>();
const commandLogger = createConsoleLogger({ prefix: 'daemon' });

/** Registry admission and HTTP discovery can both see the same pinned inspection. */
export function reportIgnoredCommandExample({ inspection, reporter }: {
  inspection: ExampleReportInspection; reporter: Pick<ErrorReporter, 'record'> | undefined;
}): void {
  if ('reason' in inspection || inspection.exampleDiagnostic === undefined || reportedExamples.has(inspection)) return;
  reportedExamples.add(inspection);
  const message = sanitizeUntrustedText({ text: inspection.exampleDiagnostic }, { diagnosticToolIds: [inspection.descriptor.id] });
  orFallbackSync({
    work: () => reporter
      ? reporter.record({ error: new Error(message), step: 'Check command contract', operation: 'tool.catalog.describe' })
      : commandLogger.warn({ message }),
    fallback: undefined,
    step: 'Report ignored command example',
  });
}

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
  const inputRecovery = buildCommandRecovery({ command, issues, input });
  return {
    ...validationFailure(executionId(), `Invalid command arguments. ${commandIssueSummary({ issues: inputRecovery.issues })} Resend the corrected input shown in the command contract.`),
    failureStage: inputRecovery.stage, inputRecovery,
  };
}
