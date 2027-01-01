/**
 * @file One tool call written as NDJSON lines on a {@link LineStream}: the surfaces the tool emits as
 * they happen, then exactly one terminal line (`result` or `throw`). The route returns the stream's
 * response straight away, so the headers leave before the work finishes; this function is the work.
 */
import { redactSecrets, ToolInputError, type SurfaceEmitter } from '@jini-ai/core';
import { handlerErrorKind, permissionRefusalMessage, settledPermissionRefusal } from '../tool-permission-refusal.js';
import { ClientFacingError, statusForError, type ReportRouteInternalError } from '@jini-ai/core/contracts/server';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { ToolRpcError } from '../remote-tool-executor.js';
import { isToolIncidentId, recordedToolIncident, ReportedToolError, toolIncidentMessage } from '../core/tool-incident.js';
import type { ToolExecutionResult, ToolExecutor } from "../tool-executor-types.js";
import type { ToolExecutionWireError, ToolExecutionWireRequest } from '../remote-tool-executor.js';
import type { LineStream } from './line-stream.js';

type StreamFailure = (required: { error: unknown; step: string }) => { errorId: string };

export function streamFailureReporter(
  { reportInternalError }: { reportInternalError: ReportRouteInternalError },
  { source }: { source: string },
): StreamFailure {
  return ({ error, step }) => {
    const reported = orFallbackSync({
      work: () => reportInternalError({ report: { source, error, step }, logSource: step, message: 'The tool could not finish. Share the error reference with support.' }),
      fallback: undefined, step,
    });
    const id = reported?.requestId;
    return { errorId: typeof id === 'string' && isToolIncidentId({ value: id }) ? id : UNAVAILABLE_ERROR_ID };
  };
}

function wireError(
  { error }: { error: unknown },
  { reportFailure }: { reportFailure?: StreamFailure | undefined } = {},
): ToolExecutionWireError {
  const refusal = wireRefusal(error);
  if (refusal) return refusal;
  if (error instanceof ToolRpcError) {
    const message = error.code === 'TOOL_NOT_DISPATCHED'
      ? 'The remote tool call did not start.' : 'The remote tool call outcome is unknown. Check what happened before repeating the call.';
    return { name: 'ToolRpcError', code: error.code, message };
  }
  const errorId = error instanceof ReportedToolError ? error.errorId
    : reportFailure?.({ error, step: 'Dispatch tool request' }).errorId ?? UNAVAILABLE_ERROR_ID;
  return { name: 'ToolExecutionFailure', code: 'INTERNAL_ERROR', message: toolIncidentMessage({ errorId }), errorId };
}

/** Only declared caller refusals can carry their message across the stream. */
function wireRefusal(error: unknown): ToolExecutionWireError | undefined {
  // A throwing executor adapter can refuse at dispatch as well as in the settled handler result.
  if (handlerErrorKind({ error }) === 'forbidden') return { name: 'ClientFacingError', code: 'FORBIDDEN', message: permissionRefusalMessage({ error }) };
  if (error instanceof ToolInputError) return {
    name: 'ToolInputError', message: redactSecrets({ input: error.message }), ...recordIdFields(error.recordIds),
  };
  if (error instanceof ClientFacingError && statusForError({ error: error.apiError }) < 500) {
    return { name: 'ClientFacingError', code: error.apiError.code, message: error.apiError.message };
  }
  return undefined;
}

type WrappedResult = ToolExecutionResult | (Omit<ToolExecutionResult, 'status'> & { status: 'unavailable' });

export interface ToolStreamExecutor {
  execute(...args: Parameters<ToolExecutor['execute']>): Promise<WrappedResult>;
}

function settleWrapped(result: WrappedResult, emitted: boolean): ToolExecutionResult {
  if (result.status !== 'unavailable') return result;
  const rejected = !emitted && result.dispatch === 'not-dispatched' && result.errorKind === 'validation';
  if (rejected && !result.workSaved && !result.receiptId) {
    return { ...result, status: 'failed' };
  }
  throw new ToolRpcError({ code: 'TOOL_OUTCOME_UNKNOWN', message: 'The remote tool call outcome is unknown.' });
}

function wireResult(
  { result }: { result: ToolExecutionResult },
  { reportFailure }: { reportFailure?: StreamFailure | undefined } = {},
): ToolExecutionResult {
  const { executionId, status, errorKind } = result;
  if (status === 'completed') return result;
  if (status === 'timed-out' || status === 'cancelled') return wireInterruptedResult(result);
  if (status !== 'failed') return { executionId, status };
  if (errorKind === 'validation') return wireValidationResult(result);
  if (errorKind === 'forbidden') return settledPermissionRefusal(result);
  return wireInternalResult({ result }, { reportFailure });
}

/** Interrupted calls can carry an existing incident, and only approval expiry is conclusive. */
function wireInterruptedResult(result: ToolExecutionResult): ToolExecutionResult {
  const { executionId, status } = result;
  const errorId = recordedToolIncident({ result });
  return { executionId, status, ...(errorId === undefined ? {} : { errorId }),
    ...(status === 'timed-out' && result.approvalTimedOut === true ? { approvalTimedOut: true } : {}) };
}

function wireInternalResult(
  { result }: { result: ToolExecutionResult },
  { reportFailure }: { reportFailure?: StreamFailure | undefined } = {},
): ToolExecutionResult {
  const errorId = recordedToolIncident({ result }) ?? reportFailure?.({
    error: new Error('Executor returned an unreported internal failure'), step: 'Settle tool request',
  }).errorId ?? UNAVAILABLE_ERROR_ID;
  return { executionId: result.executionId, status: 'failed', errorKind: 'internal', errorId, error: toolIncidentMessage({ errorId }) };
}

function wireValidationResult(
  { executionId, error, dispatch, normalizationNotes, failureStage, inputRecovery, recordIds }: ToolExecutionResult,
): ToolExecutionResult {
  return {
    executionId, status: 'failed', errorKind: 'validation',
    ...(dispatch && { dispatch }),
    error: redactSecrets({ input: error ?? '[jini:invalid_command_arguments] The tool rejected its input without supplying field details.' }),
    ...(normalizationNotes ? { normalizationNotes } : {}),
    ...(failureStage ? { failureStage } : {}),
    ...(inputRecovery ? { inputRecovery } : {}),
    ...recordIdFields(recordIds),
  };
}

function recordIdFields(value: unknown): { recordIds?: readonly string[] } {
  const recordIds = ToolInputError.validateRecordIds(value);
  return recordIds === undefined ? {} : { recordIds };
}

/** Runs one call inside host context (e.g. an AsyncLocalStorage scope) built from the wire `context`. */
export type RunWithToolContext = <T>(required: { readonly context: unknown; readonly fn: () => Promise<T> }, optional?: Record<string, never>) => Promise<T>;

/**
 * Runs `call` through `executor`, writing its lines on `stream`, and ends the stream. Surfaces are
 * dropped once the call settled. The executor's signal is the stream's: it aborts when the caller goes away.
 * Never rejects: a throw from the executor is the terminal `throw` line.
 */
export async function writeToolExecution(
  { stream, call, executor }: { readonly stream: LineStream; readonly call: Omit<ToolExecutionWireRequest, 'executionId'>; readonly executor: ToolStreamExecutor },
  { runWithContext, reportFailure }: { readonly runWithContext?: RunWithToolContext | undefined; readonly reportFailure?: StreamFailure | undefined } = {},
): Promise<void> {
  let settled = false;
  let emitted = false;
  const emitSurface: SurfaceEmitter = async (emission) => {
    if (settled) return;
    emitted = true;
    stream.write({ line: { type: 'surface', emission } });
  };
  const run = (): Promise<WrappedResult> => executor.execute(
    { principal: call.principal, run: call.run, toolId: call.toolId, input: call.input,
      ...(call.assistantApproval && { assistantApproval: call.assistantApproval }),
      ...(call.operationId === undefined ? {} : { operationId: call.operationId }) },
    { signal: stream.signal, emitSurface, ...(call.validateCommandInput ? { validateCommandInput: true } : {}) },
  );
  try {
    if (stream.signal.aborted) return;
    const result = runWithContext ? await runWithContext({ context: call.context, fn: run }) : await run();
    settled = true;
    stream.write({ line: { type: 'result', result: wireResult({ result: settleWrapped(result, emitted) }, { reportFailure }) } });
  } catch (error) {
    settled = true;
    stream.write({ line: { type: 'throw', error: wireError({ error }, { reportFailure }) } });
  } finally {
    settled = true;
    stream.end();
  }
}
