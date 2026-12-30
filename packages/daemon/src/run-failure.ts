import { constants } from 'node:os';
import { isNonArrayRecord as isRecord } from '@jini-ai/core/records';
import { failureReason, fromChildExit, fromThrown, redactSecrets, redactStandaloneCardNumbers, redactValue, type FailureRecord } from '@jini-ai/core/redaction';
import type { RunEndPayload, RunErrorPayload, RunProcessExitCause } from '@jini-ai/protocol';
import type { RunRecord } from './run-lifecycle-registry.js';
import type { FinishRunInput } from './run-lifecycle.js';
import { SECRETS_UNREADABLE_NOTE, heldSecretCandidates, splitAtPartialSecret } from './run-exact-secrets.js';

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

/** The run's exact secrets: none when the host supplied no read, `undefined` when its read failed. */
function secretsOf(record: RunRecord): readonly string[] | undefined {
  return record.readSecrets === undefined ? [] : record.readSecrets();
}

/** A failure record without its free text, for when that text cannot be checked against the secrets. */
function withoutText(failure: FailureRecord): FailureRecord {
  const { vendorMessage: _message, stderrTail: _tail, nativeEventText: _native, ...facts } = failure;
  return facts;
}

/** Masks a record again with the secrets as they are now, or drops its text when they are unreadable. */
function scrubbed(failure: FailureRecord, secrets: readonly string[] | undefined): FailureRecord {
  if (secrets === undefined) return withoutText(failure);
  return fromThrown({ error: failure }, { exactSecrets: secrets, redactCards: true });
}

function safeMessage(message: string, failure: FailureRecord, secrets: readonly string[] | undefined): string {
  if (secrets === undefined) return failure.code;
  return fromThrown({ error: message }, { exactSecrets: secrets, redactCards: true }).vendorMessage ?? failure.vendorMessage ?? failure.code;
}

/**
 * Normalize before durable append, including legacy errors from injected drivers. `secrets` is
 * `undefined` when the host's read failed: the free text is then left out.
 */
export function runErrorPayload(data: RunErrorPayload, runId: string, secrets: readonly string[] | undefined): RunErrorPayload {
  const exactSecrets = secrets ?? [];
  const raw = fromThrown({ error: data.failure ?? data.error ?? data }, { runId, code: 'AGENT_EXECUTION_FAILED', exactSecrets, redactCards: true });
  const failure = secrets === undefined ? withoutText(raw) : raw;
  const message = safeMessage(data.message, failure, secrets);
  const cause = processExitCause(data.cause);
  const { resetsAtMs } = data;
  const safePayload = {
    message, failure,
    ...(data.messageIsOutput === true ? { messageIsOutput: true as const } : {}),
    ...(cause === undefined ? {} : { cause }),
    ...(typeof resetsAtMs === 'number' && Number.isFinite(resetsAtMs) ? { resetsAtMs } : {}),
  };
  return data.error ? { ...safePayload, error: safeApiError(data.error, message, secrets) } : safePayload;
}

function safeApiError(error: NonNullable<RunErrorPayload['error']>, message: string, secrets: readonly string[] | undefined) {
  const { retryable, requestId } = error;
  const exactSecrets = secrets ?? [];
  const typed = fromThrown({ error }, { exactSecrets, redactCards: true });
  // Unreadable secrets: the vendor's text and its details stay out.
  const text = secrets === undefined ? undefined : typed.vendorMessage;
  const details = secrets === undefined ? undefined : error.details;
  return {
    code: typed.code, message: text ?? message,
    ...(retryable === undefined ? {} : { retryable }),
    ...(requestId === undefined ? {} : { requestId: safeStderr(requestId, exactSecrets, false) }),
    ...(details === undefined ? {} : { details: redactValue({ value: details }, { redactPii: false, redactCards: true, exactSecrets }) }),
  };
}

/** Hold a bounded rolling tail until close. Re-scrub the joined chunks before the final cut. */
export function safeStderr(chunk: string, exactSecrets: readonly string[] = [], redactCards = true): string {
  return redactSecrets({ input: chunk }, { redactPii: false, redactCards, exactSecrets,
    extraPatterns: [{ name: 'daemon_token', regex: /JINI_DAEMON_TOKEN\s*=\s*\S+/gi }] });
}

/** One piece of stderr: `shown` goes to the event log, `kept` to the run's rolling tail. */
export interface StderrPiece {
  readonly shown: string;
  /** Only the exact secrets are masked here: the patterns run again over the joined tail, where a shape split over chunks is whole. */
  readonly kept: string;
}

function stderrPiece(text: string, secrets: readonly string[] | undefined): StderrPiece {
  if (secrets === undefined) return { shown: SECRETS_UNREADABLE_NOTE, kept: '' };
  const kept = secrets.length === 0 ? text : redactSecrets({ input: text }, { exactSecrets: secrets, policy: 'exact-only' });
  return { shown: safeStderr(text, secrets), kept };
}

/**
 * One stderr chunk, ready to log. An end that could be the start of an exact secret is held on the
 * record for the next chunk, or for {@link heldStderrPiece} when the run ends.
 */
export function safeStderrChunk(record: RunRecord, chunk: string): StderrPiece & { held: RunRecord['heldStderr'] } {
  const secrets = secretsOf(record);
  const previous = record.heldStderr;
  const text = (previous?.text ?? '') + chunk;
  if (secrets === undefined) return { ...stderrPiece(text, secrets), held: undefined };
  // The host can rotate a value before the chunk that completes its spelling arrives.
  const candidates = mergeHeldSecrets(secrets, previous);
  const { ready, held } = splitAtPartialSecret({ text, secrets: candidates });
  const next = held === '' ? undefined : { text: held, secrets: heldSecretCandidates(held, candidates) };
  return { ...stderrPiece(ready, candidates), held: next };
}

function mergeHeldSecrets(secrets: readonly string[], held: RunRecord['heldStderr']): readonly string[] {
  return held ? [...new Set([...secrets, ...held.secrets])] : secrets;
}

/** What stderr is still held, ready to log, or `undefined` when nothing is. */
export function heldStderrPiece(record: RunRecord): StderrPiece | undefined {
  const held = record.heldStderr;
  if (held === undefined) return undefined;
  const secrets = secretsOf(record);
  return stderrPiece(held.text, secrets === undefined ? undefined : mergeHeldSecrets(secrets, held));
}

/** The caller's own `reason` for `finish()`, masked like the rest; left out when the secrets cannot be read. */
export function reasonEvidence(record: RunRecord, reason: string | undefined): { reason?: string } {
  if (reason === undefined) return {};
  if (record.readSecrets === undefined) return { reason: redactStandaloneCardNumbers({ input: reason }) };
  const secrets = record.readSecrets();
  return secrets === undefined ? {} : { reason: safeStderr(reason, secrets) };
}

/** The general code an error gets when it names none says less than the process's own exit code.
 * A signal is left out: it can be the cleanup that followed that error. */
function withExitCode(exit: FailureRecord, reported: FailureRecord | undefined): FailureRecord {
  const merged = { ...exit, ...reported };
  return merged.code === 'AGENT_EXECUTION_FAILED' && exit.code.startsWith('AGENT_EXIT_') ? { ...merged, code: exit.code } : merged;
}

export function terminalEvidence(record: RunRecord, input: FinishRunInput): Pick<RunEndPayload, 'failure' | 'reason' | 'workSaved'> {
  if (input.status !== 'failed') return {};
  const secrets = secretsOf(record);
  // Only the runtime's own signal names: any other text stays out of the failure record.
  const signal = input.signal !== null && Object.hasOwn(constants.signals, input.signal) ? input.signal : null;
  const exit = fromChildExit({ exitCode: input.code, signal, stderrTail: record.stderrTail ?? '' },
    { runId: input.runId, exactSecrets: secrets ?? [], redactCards: true });
  // Probe diagnostics belong to the failing bridge. A later SIGTERM can be cleanup of its parent.
  const reported = input.failure === undefined ? record.lastFailure
    : fromThrown({ error: { ...record.lastFailure, ...input.failure } }, { runId: input.runId, exactSecrets: secrets ?? [], redactCards: true });
  const failure = scrubbed(withExitCode(exit, reported), secrets);
  return { failure, reason: failureReason({ failure }), ...(record.workSaved ? { workSaved: true } : {}) };
}

/** Both a live finish and boot recovery read the same committed terminal payload. */
export function statusEvidence(record: RunRecord): Pick<RunEndPayload, 'failure' | 'reason'> {
  if (record.status.state !== 'failed') return {};
  const data = record.terminalEndEntry?.data as RunEndPayload | undefined;
  if (!data?.failure) return {};
  const failure = scrubbed(fromThrown({ error: data.failure }, { runId: record.status.id }), secretsOf(record));
  return { failure, reason: failureReason({ failure }) };
}
