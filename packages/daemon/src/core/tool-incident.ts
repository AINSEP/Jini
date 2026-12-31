import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { formatIncidentCopy, UNAVAILABLE_ERROR_ID, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { exportSafeName } from '@jini-ai/core/redaction';
import type { ToolExecutionResult } from '../tool-executor-types.js';

// Keep the rejection off the result, including during serialization and audit inspection.
export const toolFailureSources = new WeakMap<ToolExecutionResult, {
  error: unknown;
  redact?: (required: { text: string }) => { text: string };
}>();
// Diagnostic frames stay outside the result even when a tool returns it verbatim.
export const toolFailureStacks = new WeakMap<ToolExecutionResult, string>();

const toolIncident = Symbol('tool incident');
const ID_PATTERN = /^ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/;

export function isToolIncidentId({ value }: { value: string }): boolean {
  return value !== UNAVAILABLE_ERROR_ID && ID_PATTERN.test(value);
}

export function toolIncidentMessage({ errorId }: { errorId: string }): string {
  // The transport fallback can carry a sentinel without a support record.
  if (!isToolIncidentId({ value: errorId })) return 'The tool could not finish.';
  return formatIncidentCopy({ message: 'The tool could not finish. Share the error reference with support.', reference: errorId });
}

/** A printable ID alone is public data. Only the settlement owner or a trusted peer stamps it. */
export function stampToolIncident({ result, errorId }: { result: ToolExecutionResult; errorId: string }): ToolExecutionResult {
  const stamped = { ...result, errorId };
  if (!isToolIncidentId({ value: errorId })) return stamped;
  return Object.defineProperty(stamped, toolIncident, { value: errorId });
}

export function recordedToolIncident({ result }: { result: ToolExecutionResult }): string | undefined {
  return (result as ToolExecutionResult & { [toolIncident]?: string })[toolIncident];
}

export class ReportedToolError extends Error {
  override readonly name = 'ToolExecutionFailure';
  readonly code = 'INTERNAL_ERROR';
  readonly errorId: string;

  constructor(
    { errorId }: { errorId: string },
    { message = toolIncidentMessage({ errorId }), cause }: { message?: string; cause?: unknown } = {},
  ) {
    super(message, { cause });
    this.errorId = errorId;
  }
}

export function recordToolIncident(
  { error, step, executionId, ownership }: {
    error: unknown; step: string; executionId: string;
    ownership?: { runId: string; toolId?: string; operationId?: string } | undefined;
  },
  { reporter }: { reporter?: Pick<ErrorReporter, 'record'> | undefined } = {},
): string {
  const toolId = exportSafeName(ownership?.toolId);
  const recorded = orFallbackSync({
    work: () => reporter?.record({ error, step, operation: 'tool.call' }, { attributes: {
      'tool.execution_id': executionId,
      ...(toolId === undefined ? {} : { 'tool.id': toolId }),
      ...(ownership ? { 'agent.run.id': ownership.runId } : {}),
      ...(ownership?.operationId === undefined ? {} : { 'tool.operation_id': ownership.operationId }),
    } }),
    fallback: undefined, step,
  });
  return recorded?.errorId ?? UNAVAILABLE_ERROR_ID;
}
