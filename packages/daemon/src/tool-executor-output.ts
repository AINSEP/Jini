import { schemaFailure } from './tool-output-schema.js';
import { readTrackerValue } from '@jini-ai/core/errors/idioms';
import { isAbortError } from '@jini-ai/core/text';
import { errorMessageOf } from '@jini-ai/core/primitives';
import { CORE_ERROR_SENTENCES, interpolateSentence } from '@jini-ai/core/errors/sentences';
import { RecordVersionConflictError, VERSION_CONFLICT_CODE } from '@jini-ai/core/optimistic-concurrency';
import { redactSecrets, ToolInputError, type ToolDescriptor } from '@jini-ai/core';
import { handlerErrorKind, permissionRefusalMessage, settledPermissionRefusal } from './tool-permission-refusal.js';
import type { DenialExplanation } from './denial-explanations.js';
import { formatNormalizationNotes } from '@jini-ai/core/tool-input-repairs';
import { UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { toolFailureSources, isToolIncidentId, recordToolIncident, ReportedToolError, stampToolIncident, toolIncidentMessage } from './core/tool-incident.js';
import { APPROVAL_TIMEOUT_MESSAGE } from './tool-executor-approval.js';
import type { CreateToolExecutorOptions } from './tool-executor-types.js';
import type { createExecutionAppendEvent } from './tool-executor-audit.js';
import type { ToolExecutionAuditRecord, ToolExecutionResult, ToolExecutionErrorKind, ToolOutputValidation } from './tool-executor-types.js';

/**
 * Enforces `maxOutputBytes` in BYTES, which is what the option is named for.
 *
 * `String.length` and `String.slice` count UTF-16 code units, so this previously let any non-ASCII
 * output through at up to ~3x the configured cap (CJK and emoji are 3–4 UTF-8 bytes per code unit)
 * — precisely the case a byte cap exists to bound. Slicing by code units also cannot split a
 * surrogate pair safely.
 *
 * The byte slice is decoded non-fatally and one trailing U+FFFD is dropped: cutting mid-sequence
 * produces exactly one replacement character at the end, and emitting that as the last visible
 * glyph of every truncated multi-byte output is worse than losing one already-truncated character.
 */
function truncateOutput(output: unknown, maxOutputBytes: number | undefined): { output: unknown; truncated: boolean } {
  if (!maxOutputBytes || typeof output !== 'string') return { output, truncated: false };
  const encoded = Buffer.from(output, 'utf8');
  if (encoded.byteLength <= maxOutputBytes) return { output, truncated: false };
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(encoded.subarray(0, maxOutputBytes));
  return { output: decoded.endsWith('�') ? decoded.slice(0, -1) : decoded, truncated: true };
}

export function createExecutionTerminal(
  { appendEvent }: { appendEvent: ReturnType<typeof createExecutionAppendEvent> },
  { reporter, ownershipOf }: IncidentReporting = {},
) {
  function terminal({ executionId, status, approvalTimedOut, explanation }: {
    executionId: string; status: 'cancelled' | 'denied' | 'confirmation-denied' | 'timed-out'; approvalTimedOut?: true; explanation?: DenialExplanation;
  }): ToolExecutionResult {
    if (approvalTimedOut) {
      const error = APPROVAL_TIMEOUT_MESSAGE;
      // Capture ownership before the terminal transition can evict the audit record.
      const ownership = ownershipOf?.(executionId);
      appendEvent(executionId, status, error);
      const result: ToolExecutionResult = { executionId, status, approvalTimedOut, error };
      if (!reporter) return result;
      const cause = new Error(error);
      // The wait expired without a thrown exception. This stack would point to the recorder.
      delete cause.stack;
      const errorId = recordToolIncident({ executionId, error: cause, step: 'Wait for tool approval', ownership }, { reporter });
      return isToolIncidentId({ value: errorId }) ? stampToolIncident({ result, errorId }) : result;
    }
    // Records a terminal transition that carries no detail and returns its bare result.
    appendEvent(executionId, status, explanation?.error);
    return { executionId, status, ...explanation };
  }
  return terminal;
}

type FailureReporting = CreateToolExecutorOptions['failureReporting'];
type IncidentReporting = NonNullable<FailureReporting> & {
  ownershipOf?: ((executionId: string) => Pick<ToolExecutionAuditRecord, 'runId' | 'toolId' | 'operationId'> | undefined) | undefined;
};
type GateFailure = { executionId: string; error: 'authorization failed' | 'confirmation failed'; cause: unknown };

export function createExecutionOperationalFailure(
  { appendEvent }: { appendEvent: ReturnType<typeof createExecutionAppendEvent> },
  { reporter, ownershipOf }: IncidentReporting = {},
): (required: GateFailure) => ToolExecutionResult {
  /** Records an operational (non-decision) failure under a fixed message that never carries the exception text. */
  function operationalFailure({ executionId, error, cause }: GateFailure): ToolExecutionResult {
    if (reporter) {
      const step = error === 'authorization failed' ? 'Authorize tool' : 'Confirm tool';
      const result = safeInternalFailure({ executionId, err: cause, step }, { reporter, ownershipOf });
      appendEvent(executionId, 'failed', result.error);
      return result;
    }
    appendEvent(executionId, 'failed', error);
    const result: ToolExecutionResult = { executionId, status: 'failed', error };
    toolFailureSources.set(result, { error: cause });
    return result;
  }
  return operationalFailure;
}

function safeInternalFailure(
  { executionId, err, step, normalizationNotes }: { executionId: string; err: unknown; step: string; normalizationNotes?: readonly string[] },
  { reporter, ownershipOf }: IncidentReporting = {},
): ToolExecutionResult {
  const errorId = recordToolIncident({ error: err, step, executionId, ownership: ownershipOf?.(executionId) }, { reporter });
  const result: ToolExecutionResult = { executionId, status: 'failed', errorKind: 'internal', error: toolIncidentMessage({ errorId }), errorId,
    ...(normalizationNotes?.length ? { normalizationNotes } : {}) };
  // A downstream boundary can still record this when no incident owner was available here.
  if (errorId !== UNAVAILABLE_ERROR_ID) return stampToolIncident({ result, errorId });
  toolFailureSources.set(result, { error: err });
  return result;
}

function recordInterruptedFailure(
  { executionId, err, abortReason }: { executionId: string; err: unknown; abortReason: unknown },
  { reporter, ownershipOf }: IncidentReporting = {},
): void {
  // An abort acknowledgement and an already-recorded nested failure need no new incident.
  const acknowledged = readTrackerValue({
    read: () => isAbortError({ error: err }) || err instanceof ReportedToolError || (abortReason !== undefined && err instanceof Error && err.cause === abortReason),
  });
  if (err === abortReason || acknowledged) return;
  recordToolIncident({ executionId, error: err, step: 'Run interrupted tool', ownership: ownershipOf?.(executionId) }, { reporter });
}

function interruption(timedOut: boolean, aborted: boolean): 'timed-out' | 'cancelled' | undefined {
  // Expiration aborts the signal too, so retain its more specific terminal status.
  if (timedOut) return 'timed-out';
  return aborted ? 'cancelled' : undefined;
}

type FailureResult = (
  required: { executionId: string; err: unknown; timedOut: boolean; aborted: boolean; abortReason?: unknown },
  optional?: { normalizationNotes?: readonly string[]; guidance?: string },
) => ToolExecutionResult;

export function createExecutionFailureResult(
  { terminal, appendEvent }: { terminal: ReturnType<typeof createExecutionTerminal>; appendEvent: ReturnType<typeof createExecutionAppendEvent> },
  { failureReporting }: { failureReporting?: IncidentReporting | undefined } = {},
): FailureResult {
  /**
   * Classifies a handler rejection into its terminal result, recording the matching transition.
   * Input errors and the legacy disclosure path retain prepared guidance in the result.
   * Incident copy remains fixed and the audit records the same reference.
   */
  function failureResult(
    { executionId, err, timedOut, aborted, abortReason }: { executionId: string; err: unknown; timedOut: boolean; aborted: boolean; abortReason?: unknown },
    { normalizationNotes = [], guidance = '' }: { normalizationNotes?: readonly string[]; guidance?: string } = {},
  ): ToolExecutionResult {
    const status = interruption(timedOut, aborted);
    if (status !== undefined) {
      // Preserve the terminal result while recording an unrelated rejection that raced cancellation.
      recordInterruptedFailure({ executionId, err, abortReason }, failureReporting);
      return terminal({ executionId, status });
    }
    if (err instanceof ReportedToolError) {
      const error = errorMessageOf({ error: err });
      appendEvent(executionId, 'failed', error);
      // The result preserves the caller-facing copy of an already recorded incident.
      return stampToolIncident({ result: { executionId, status: 'failed', errorKind: 'internal', error }, errorId: err.errorId });
    }
    const errorKind = handlerErrorKind({ error: err });
    // A permission denial is final for these credentials. Guidance could invite an invalid retry.
    if (errorKind === 'forbidden') {
      appendEvent(executionId, 'failed', 'Tool permission refused.');
      return settledPermissionRefusal({ executionId, error: permissionRefusalMessage({ error: err }) });
    }
    if (failureReporting && errorKind === 'internal') {
      const result = safeInternalFailure({ executionId, err, step: 'Run tool', normalizationNotes }, failureReporting);
      appendEvent(executionId, 'failed', result.error);
      return result;
    }
    const result = legacyFailureResult({ executionId, err, errorKind, normalizationNotes, guidance }, { redact: failureReporting !== undefined });
    if (errorKind === 'internal') toolFailureSources.set(result.result, { error: err });
    appendEvent(executionId, 'failed', result.auditDetail);
    return result.result;
  }
  return failureResult;
}

function legacyFailureResult(
  { executionId, err, errorKind, normalizationNotes, guidance }: {
    executionId: string; err: unknown; errorKind: ToolExecutionErrorKind; normalizationNotes: readonly string[]; guidance: string;
  },
  { redact = false }: { redact?: boolean } = {},
): { result: ToolExecutionResult; auditDetail: string } {
  // The daemon projects its shared conflict copy without exposing the record ID or versions.
  const detail = err instanceof RecordVersionConflictError ? publicVersionConflictText()
    : err instanceof Error ? err.message : String(err);
  const text = redact ? redactSecrets({ input: detail }) : detail;
  const notes = formatNormalizationNotes(normalizationNotes);
  const auditDetail = notes === undefined ? text : `${text}\n${notes}`;
  const error = guidance ? `${auditDetail}\n\n${guidance}` : auditDetail;
  return { auditDetail, result: {
    executionId, status: 'failed', error, errorKind,
    ...(normalizationNotes.length ? { normalizationNotes } : {}), ...validationMetadata(err),
  } };
}

function validationMetadata(error: unknown): Pick<ToolExecutionResult, 'recordIds' | 'dispatch'> {
  if (!(error instanceof ToolInputError)) return {};
  return {
    ...(error.recordIds && { recordIds: error.recordIds }),
    ...(error.dispatch && { dispatch: error.dispatch }),
  };
}

type InjectedValidation = Exclude<ToolOutputValidation, { mode: 'json-schema' }>;
const UNEXPECTED_RESULT = 'The tool returned an unexpected result.';

/** A throwing validator counts as a failed check, so its message or error tree can never escape. */
function outputMatches({ validation, schema, value }: { validation: InjectedValidation; schema: unknown; value: unknown }): boolean {
  try {
    return validation.validator.validate({ schema, value }, {}) === true;
  } catch {
    return false;
  }
}

/** A failing diagnostic sink must not turn a report-mode call into a failure. */
function reportSafely({ validation, toolId }: { validation: InjectedValidation; toolId: string }): void {
  try {
    validation.reportMismatch({ toolId, code: 'TOOL_OUTPUT_SCHEMA_MISMATCH' });
  } catch {
    // Reporting is best-effort; the result it describes is still returned.
  }
}

/**
 * Whether the raw output may settle as `completed`. Tools without a declared schema, and executors
 * without a validator, always may. A report-mode mismatch reports and still settles.
 */
function acceptsDeclaredOutput({ descriptor, rawOutput }: { descriptor: ToolDescriptor; rawOutput: unknown }, { validation }: { validation?: ToolOutputValidation | undefined } = {}): boolean {
  if (!validation || validation.mode === 'json-schema' || descriptor.outputSchema === undefined) return true;
  if (outputMatches({ validation, schema: descriptor.outputSchema, value: rawOutput })) return true;
  if (validation.mode === 'enforce') return false;
  reportSafely({ validation, toolId: descriptor.id });
  return true;
}

export function createExecutionSettleOutput(
  { terminal, failureResult, appendEvent }: { terminal: ReturnType<typeof createExecutionTerminal>; failureResult: ReturnType<typeof createExecutionFailureResult>; appendEvent: ReturnType<typeof createExecutionAppendEvent> },
  { outputValidation }: { outputValidation?: ToolOutputValidation | undefined } = {},
) {
  /**
   * Turns a resolved handler output into the terminal result: `completed` with the guidance-
   * annotated, truncated output and separate normalization notes, or the terminal state the call
   * already reached when the handler resolved after it.
   */
  function settleOutput(
    { executionId, rawOutput, descriptor, timedOut, aborted, committed }: { committed: boolean; executionId: string; rawOutput: unknown; descriptor: ToolDescriptor; timedOut: boolean; aborted: boolean },
    { guidance, normalizationNotes }: { guidance: string; normalizationNotes: readonly string[] },
  ): ToolExecutionResult {
    // A handler is not OBLIGED to honour `signal` — it is handed one, not policed by one. A
    // handler that ignores it and resolves normally after the timer fired (or after `cancel`)
    // used to land here and be recorded `completed`, because the timeout/abort state was only
    // ever consulted in the `catch`. That reports success for a call the contract has already
    // declared terminal in the other direction: the caller was told `timed-out`/`cancelled` is
    // final (see this module's state-machine doc), the audit trail said `completed`, and the two
    // disagreed. Whether the handler cooperated does not change what happened to the CALL.
    if (timedOut || aborted) {
      return terminal({ executionId, status: timedOut ? 'timed-out' : 'cancelled' });
    }
    // Bad tool output is a server contract problem, not bad caller input.
    // The RAW value is checked, before guidance or truncation decorate it. Notes stay separate.
    if (outputValidation?.mode === 'json-schema') {
      const mismatch = schemaFailure({ descriptor, rawOutput, executionId, committed }, outputValidation);
      if (mismatch) {
        appendEvent(executionId, 'failed', mismatch.error);
        return mismatch;
      }
    }
    if (!acceptsDeclaredOutput({ descriptor, rawOutput }, { validation: outputValidation })) {
      return failureResult({ executionId, err: new Error(UNEXPECTED_RESULT), timedOut, aborted }, { guidance, normalizationNotes });
    }
    const { output, truncated } = truncateOutput(attachToolGuidance({ output: rawOutput, guidance }), descriptor.maxOutputBytes);
    appendEvent(executionId, 'completed');
    return { executionId, status: 'completed', output, truncated, ...(normalizationNotes.length ? { normalizationNotes } : {}) };
  }
  return settleOutput;
}

/** Preserve ordinary object fields while adding model-facing guidance to this tool result. */
function attachToolGuidance({ output, guidance }: { output: unknown; guidance: string }): unknown {
  if (!guidance) return output;
  if (typeof output === 'string') return `${output}\n\n${guidance}`;
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    // MCP envelopes are projected by their content blocks; an extra JSON property may be ignored.
    if ('content' in output && Array.isArray(output.content)) return { ...output, content: [...output.content, { type: 'text', text: guidance }] };
    return { ...output, agentPluginGuidance: guidance };
  }
  return { result: output, agentPluginGuidance: guidance };
}

function publicVersionConflictText(): string {
  const { message } = CORE_ERROR_SENTENCES.codes[VERSION_CONFLICT_CODE]!;
  return `${VERSION_CONFLICT_CODE}: ${interpolateSentence({ text: message })}`;
}
