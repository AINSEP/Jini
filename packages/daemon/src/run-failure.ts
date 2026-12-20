import { constants } from 'node:os';
import { isNonArrayRecord as isRecord } from '@jini-ai/core/records';
import { failureReason, fromChildExit, fromThrown, redactSecrets, redactValue, type FailureRecord } from '@jini-ai/core/redaction';
import type { RunEndPayload, RunErrorPayload, RunProcessExitCause } from '@jini-ai/protocol';
import type { RunRecord } from './run-lifecycle-registry.js';
import type { FinishRunInput } from './run-lifecycle.js';

export function processExitCause(value: unknown): RunProcessExitCause | undefined {
  const candidate = { value };
  if (!isRecord(candidate)) return undefined;
  const { kind, stage, code, signal } = candidate.value;
  if (kind !== 'process_exit' || stage !== 'child_close') return undefined;
  // Copy only validated process evidence. Raw provider error fields can contain secrets.
  if (code !== null && (typeof code !== 'number' || !Number.isSafeInteger(code))) return undefined;
  if (signal !== null && (typeof signal !== 'string' || !Object.hasOwn(constants.signals, signal))) return undefined;
  return { kind, stage, code, signal };
}

/** Normalize before durable append, including legacy errors from injected drivers. */
export function runErrorPayload(data: RunErrorPayload, runId: string): RunErrorPayload {
  const failure = fromThrown({ error: data.failure ?? data.error ?? data }, { runId, code: 'AGENT_EXECUTION_FAILED' });
  const message = fromThrown({ error: data.message }).vendorMessage ?? failure.vendorMessage ?? failure.code;
  const cause = processExitCause(data.cause);
  const safePayload = { message, failure, ...(cause === undefined ? {} : { cause }) };
  return data.error ? { ...safePayload, error: safeApiError(data.error, message) } : safePayload;
}

function safeApiError(error: NonNullable<RunErrorPayload['error']>, message: string) {
  const { details, retryable, requestId } = error;
  const typed = fromThrown({ error });
  return {
    code: typed.code, message: typed.vendorMessage ?? message,
    ...(retryable === undefined ? {} : { retryable }),
    ...(requestId === undefined ? {} : { requestId: safeStderr(requestId) }),
    ...(details === undefined ? {} : { details: redactValue({ value: details }, { redactPii: false }) }),
  };
}

/** Hold a bounded rolling tail until close. Re-scrub the joined chunks before the final cut. */
export function safeStderr(chunk: string): string {
  return redactSecrets({ input: chunk }, { redactPii: false,
    extraPatterns: [{ name: 'daemon_token', regex: /JINI_DAEMON_TOKEN\s*=\s*\S+/gi }] });
}

export function terminalEvidence(record: RunRecord, input: FinishRunInput): Pick<RunEndPayload, 'failure' | 'reason'> {
  if (input.status !== 'failed') return {};
  const exit = fromChildExit({ exitCode: input.code, signal: input.signal, stderrTail: record.stderrTail ?? '' }, { runId: input.runId });
  // Probe diagnostics belong to the failing bridge. A later SIGTERM can be cleanup of its parent.
  const failure: FailureRecord = { ...exit, ...record.lastFailure };
  return { failure, reason: failureReason({ failure }) };
}

/** Both a live finish and boot recovery read the same committed terminal payload. */
export function statusEvidence(record: RunRecord): Pick<RunEndPayload, 'failure' | 'reason'> {
  if (record.status.state !== 'failed') return {};
  const data = record.terminalEndEntry?.data as RunEndPayload | undefined;
  if (!data?.failure) return {};
  const failure = fromThrown({ error: data.failure }, { runId: record.status.id });
  return { failure, reason: failureReason({ failure }) };
}
