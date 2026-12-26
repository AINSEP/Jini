/**
 * @file A failed run as a row of the error list, whatever the capture level. A run whose error was
 * reported as an incident shares that incident's id: the run writes a placeholder (`synthetic`) that
 * the incident replaces, so the two are one row whichever arrives first.
 */
import { failureReason, fromThrown, type FailureRecord } from '@jini-ai/core/redaction';
import type { EvidenceRule } from './evidence-masking.js';
import type { AiTraceRunFinished } from '@jini-ai/core/contracts/ai-trace';
import { isIncidentId, UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import type { AiTraceRowSettings } from './ai-trace-rows.js';
import { errorFactStatements, supersededFactStatements } from './error-facts.js';
import { REPLACEABLE_ERROR } from './observability-rows.js';
import { maskErrorText } from './redaction.js';
import { ERROR_KEY, upsert, type Statement } from './statements.js';

const OPERATION = 'run.failure';
const ERROR_TYPE = 'RunFailure';

type Settings = AiTraceRowSettings & { readonly launchId: string | null };

export function incidentIdOf(event: AiTraceRunFinished): string | undefined {
  const id = event.error?.errorId;
  return id !== undefined && id !== UNAVAILABLE_ERROR_ID && isIncidentId(id) ? id : undefined;
}

function masked(text: string, settings: Settings): string {
  return maskErrorText({ text, secrets: settings.secrets, homeDir: settings.homeDir });
}

/** The structured failure with every text masked. Its message and stderr follow the store's policy. */
function failureFacts(event: AiTraceRunFinished, settings: Settings): FailureRecord | undefined {
  if (!event.error?.failure) return undefined;
  const safe = fromThrown({ error: event.error.failure }, { exactSecrets: settings.secrets });
  const { vendorMessage, stderrTail, nativeEventText, ...facts } = Object.fromEntries(Object.entries(safe).map(([key, value]) =>
    [key, typeof value === 'string' ? masked(value, settings) : value])) as unknown as FailureRecord;
  const full = settings.capture === 'full';
  const messageKept = settings.errorText === 'redacted' && (full || event.error.messageIsOutput !== true);
  if (!messageKept) return facts;
  return {
    ...facts,
    ...(vendorMessage !== undefined && { vendorMessage }),
    ...(nativeEventText !== undefined && { nativeEventText }),
    ...(full && stderrTail !== undefined && { stderrTail }),
  };
}

/** The run's own message, when it adds something to the facts. */
function runMessage(event: AiTraceRunFinished, facts: FailureRecord | undefined, settings: Settings): string | undefined {
  const error = event.error;
  if (!error || (error.messageIsOutput === true && settings.capture !== 'full')) return undefined;
  const repeated = ['run_error', error.code, facts?.code];
  return repeated.includes(error.message) ? undefined : masked(error.message, settings);
}

function rowMessage({ event, facts, code, settings }: {
  event: AiTraceRunFinished; facts: FailureRecord | undefined; code: string | null; settings: Settings;
}): string {
  if (settings.errorText !== 'redacted') return code === null ? ERROR_TYPE : `${ERROR_TYPE} [${code}]`;
  const text = facts?.vendorMessage ?? runMessage(event, facts, settings);
  const failure: FailureRecord = { ...(facts ?? { code: code ?? ERROR_TYPE }), ...(text !== undefined && { vendorMessage: text }) };
  return masked(failureReason({ failure }), settings);
}

function diagnosticMessage(event: AiTraceRunFinished, code: string | null, settings: Settings): string {
  const diagnostic = { ...settings, capture: 'metadata' as const };
  return rowMessage({ event, facts: failureFacts(event, diagnostic), code, settings: diagnostic }).slice(0, 8192);
}

// The incident came first: give it the run's trace, which opens the run's steps, and keep its own.
function runTraceLink({ errorId, traceId, settings, blank }: { errorId: string; traceId: string; settings: Settings; blank: boolean }): Statement {
  const { app, scenario, commit } = settings.tags;
  return {
    sql: `UPDATE errors SET attributes = CASE WHEN ? THEN '{}' WHEN trace_id <> ? THEN json_set(attributes, '$."incident.trace_id"', trace_id) ELSE attributes END,
      trace_id = ? WHERE app = ? AND scenario = ? AND "commit" = ? AND error_id = ? AND synthetic = 0`,
    params: [Number(blank), traceId, traceId, app, scenario, commit, errorId],
  };
}

/** The statements that list one failed run. Without an incident id the row is the run's own.
 * A deterministic incident ID makes a repeated terminal delivery an upsert. Using the existing
 * errors table keeps the full bounded fields queryable beside the errors hosts report. */
export function runFailureStatements({ event, settings, rule }: { event: AiTraceRunFinished; settings: Settings; rule: EvidenceRule }): readonly Statement[] {
  const incidentId = incidentIdOf(event);
  const synthetic = incidentId !== undefined;
  const errorId = incidentId ?? `${OPERATION}:${event.traceId}`;
  const facts = failureFacts(event, settings);
  const rawCode = facts?.code ?? event.error?.code;
  const code = rawCode ? masked(rawCode, settings) : null;
  const row = upsert({ table: 'errors', conflictOn: ERROR_KEY,
    // A placeholder replaces only a row whose ID came from outside, and none of that row's text stays.
    ...(synthetic && { updateWhere: REPLACEABLE_ERROR }), row: {
      ...settings.tags, provisional: null, stack: null, label: null, details: null, span_id: null, synthetic: synthetic ? 1 : 0, error_id: errorId, trace_id: event.traceId,
      operation: OPERATION, run_failure: 1, occurred_at: event.at, level: 'error', code,
      message: rowMessage({ event, facts, code, settings }).slice(0, 8192),
    diagnostic_message: diagnosticMessage(event, code, settings), attributes: JSON.stringify(facts ?? {}),
    } });
  return [
    // Does nothing for the run's own ID, which nothing outside can have written.
    ...supersededFactStatements({ errorId, tags: settings.tags }),
    row,
    ...(synthetic ? [runTraceLink({ errorId, traceId: event.traceId, settings, blank: rule === null })] : []),
    ...errorFactStatements({
      errorId, synthetic, origin: 'ai', occurredAt: event.at, tags: settings.tags, launchId: settings.launchId,
      facts: { type: ERROR_TYPE, code, operation: OPERATION, locations: [] },
    }),
  ];
}
