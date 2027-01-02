/** @file What a page may send, and the check that accepts it. Text is redacted as it is accepted and
 * fields not named here are dropped, including any `origin`: the server says where a report is from. */
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { createHash, createHmac } from 'node:crypto';
import {
  admitTelemetryAttributes, createTelemetryAttributeDiagnostic, isTelemetryAlias, telemetryAliasScope, browserObservabilityBatchSize, traceIdsFromTraceparent, type TraceIds, type AgentRunStatus, type OperationAttributes,
} from '@jini-ai/core/contracts/observability';
import type { PagePaintSignal } from '@jini-ai/core/contracts/observability-module';
import { isIncidentId, UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { redactOutboundError, redactOutboundUrl, redactSecrets } from '@jini-ai/core/redaction';
import { activityLabels, admittedActivity, type BrowserActivityLabels, type BrowserActivityStep } from '../browser-activity.js';
import { ERROR_CODE, ERROR_NAME, MAX_CAUSE_DEPTH, MAX_LINKED_ERRORS, type BrowserError } from '../browser-error.js';
import { fields, finite, flag, nullable, oneOf, optional, plainObject, refuse, textUpTo, type Check } from './check.js';

const attributeLogger = createConsoleLogger({ prefix: '[observability]' });

const MAX_DURATION_MS = 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

export interface BrowserTiming { startedAt: number; durationMs: number }
export type { BrowserError };
/** As accepted: `causesCut` is set here, never taken from the page. */
export type AcceptedBrowserError = BrowserError & { causesCut?: true };
export interface BrowserErrorContext { operation: string; attributes: OperationAttributes; level?: 'warning' | 'error'; incidentId?: string }

export type TimedBrowserEvent =
  | { type: 'operation'; input: { name: string; attributes: OperationAttributes; traceparent?: string }; outcome: { outcome: string; failed: boolean; attributes: OperationAttributes } }
  | { type: 'finished'; input: { kind: string; name: string; attributes: OperationAttributes; traceparent?: string }; outcome: { outcome: string; failed: boolean } }
  | { type: 'request'; input: { method: string; path: string }; outcome: { statusCode: number; routePattern: string; failed?: boolean; outcome?: string }; requestId?: string }
  | { type: 'db'; input: { system: string }; outcome: { operation: string; table?: string; error?: string } }
  | { type: 'outbound'; input: { method: string; url: string }; spanContext?: TraceIds; outcome: { statusCode?: number; error?: string; reason?: string } }
  | { type: 'agent'; input: { runId: string }; options: { traceparent?: string; agentName?: string };
      outcome: { status: AgentRunStatus; error?: string; usage?: { inputTokens?: number; outputTokens?: number } } };

export type BrowserEvent =
  | (TimedBrowserEvent & { timing?: BrowserTiming })
  | { type: 'error'; error: AcceptedBrowserError; activity?: BrowserActivityStep[]; context: BrowserErrorContext }
  | { type: 'metric'; input: { name: string; value: number }; options: { kind?: 'counter' | 'gauge' | 'histogram'; unit?: string; attributes: OperationAttributes } }
  | { type: 'page_paint'; paint: Omit<PagePaintSignal, 'kind' | 'at'> };

const redact = (input: string) => redactSecrets({ input });

function cleanText(max: number): Check<string> {
  const check = textUpTo(max);
  return (value, at) => redact(check(value, at));
}

const label = cleanText(256);
const maybeLabel = optional(label);
const maybeNumber = optional(finite);

function matching(pattern: RegExp, what: string): Check<string> {
  return (value, at) => (typeof value === 'string' && pattern.test(value) ? value : refuse(at, what));
}

function checkedAttributes(app: string): Check<OperationAttributes> {
  let key: Buffer | undefined;
  const onDrop = createTelemetryAttributeDiagnostic(globalThis, name => attributeLogger.warn({ message: 'Dropped an attribute.' }, { meta: { name } }));
  const alias = (raw: string): string => {
    if (isTelemetryAlias(raw)) return raw;
    key ??= createHash('sha256').update(telemetryAliasScope(app)).digest();
    return `~${createHmac('sha256', key).update(raw).digest('base64url')}`;
  };
  return (value, at) => value === undefined ? {} : admitTelemetryAttributes(plainObject(value, at), { alias, onDrop, mask: redact });
}

/** A page's clock can be wrong. A start more than a day from the server's time is replaced by it, so
 * one bad clock cannot hide a row from time filters or make it outlive retention. */
function timing(now: () => number): Check<BrowserTiming> {
  const shape = fields<BrowserTiming>({ startedAt: finite, durationMs: finite });
  return (value, at) => {
    const { startedAt, durationMs } = shape(value, at);
    if (startedAt < 0 || durationMs < 0) refuse(at, 'a start and a duration of zero or more');
    const skewed = Math.abs(startedAt - now()) > MAX_CLOCK_SKEW_MS;
    return { startedAt: skewed ? now() : startedAt, durationMs: Math.min(durationMs, MAX_DURATION_MS) };
  };
}

const withoutQuery: Check<string> = (value, at) => label(value, at).replace(/[?#][\s\S]*$/, '');

/** A route pattern or a path. A query or fragment is cut, and a full address is refused. */
const pagePath: Check<string> = (value, at) => {
  const path = withoutQuery(value, at);
  return path.startsWith('/') && !path.startsWith('//') ? path : refuse(at, 'a path that starts with one /');
};

/** A request's route or path, held to the same rule as a page except that it need not start with `/`:
 * a server names a request no route matched `unmatched`. */
const routeName: Check<string> = (value, at) => {
  const route = withoutQuery(value, at);
  return route.startsWith('//') || route.includes('://') ? refuse(at, 'a route or path, not a full address') : route;
};

const maybeFigure = nullable(finite);
const paint = fields<Omit<PagePaintSignal, 'kind' | 'at'>>({
  page: pagePath, firstContentMs: maybeFigure, largestContentMs: maybeFigure, navigation: optional(oneOf(['first_load', 'in_app'])),
  firstByteMs: maybeFigure, interactionDelayMs: maybeFigure, layoutShift: maybeFigure,
});

/** A name or code that is not a short label, or that redaction would change, is left out. */
function errorLabel(pattern: RegExp): Check<string | undefined> {
  return value => (typeof value === 'string' && pattern.test(value) && redact(value) === value ? value : undefined);
}

/** An error with its causes and grouped errors, held to a depth and a total count. A longer chain is
 * cut there and marked, so one unusual error does not cost the page its whole batch. */
const browserError: Check<AcceptedBrowserError> = (value, at) => {
  let seen = 0;
  let cut = false;
  const atDepth = (depth: number): Check<BrowserError> => (entry, where) => {
    seen += 1;
    const linked = (member: unknown, here: string): BrowserError[] => {
      if (depth >= MAX_CAUSE_DEPTH || seen > MAX_LINKED_ERRORS) { cut = true; return []; }
      return [atDepth(depth + 1)(member, here)];
    };
    const members: Check<BrowserError[]> = (list, here) => (Array.isArray(list)
      ? list.flatMap((member: unknown, index) => linked(member, `${here}[${index}]`))
      : refuse(here, 'a list of errors'));
    return fields<BrowserError>({
      name: errorLabel(ERROR_NAME), code: errorLabel(ERROR_CODE), message: cleanText(1024), stack: optional(cleanText(2048)),
      cause: optional((cause, here) => linked(cause, here)[0]), errors: optional(members),
    })(entry, where);
  };
  const error = atDepth(0)(value, at);
  return cut ? { ...error, causesCut: true } : error;
};

/** The ID the page already showed. Anything else is not used, so the report gets a new one. */
const incidentId: Check<string | undefined> = value => (isIncidentId(value) && value !== UNAVAILABLE_ERROR_ID ? value : undefined);

/** Parsed before it is masked: a masked address is no longer a URL, and its host would be lost. */
const outboundUrl: Check<string> = (value, at) => redactOutboundUrl({ url: textUpTo(256)(value, at) });
const outboundError: Check<string> = (value, at) => redactOutboundError({ error: textUpTo(256)(value, at) });

type EventShape = Check<BrowserEvent>;

// Ignore invalid correlation hints while still accepting the measurement.
const spanContext: Check<TraceIds | undefined> = value =>
  traceIdsFromTraceparent({ traceparent: typeof value === 'string' && value.length === 55 ? value : undefined });

function eventShapes(now: () => number, attributes: Check<OperationAttributes>, allowsActivity: ReturnType<typeof activityLabels>): Record<BrowserEvent['type'], EventShape> {
  const type: Check<string> = value => value as string;
  const timed = timing(now);
  const maybeTiming = optional(timed);
  const shape = (rest: Record<string, Check<unknown>>) => fields<Record<string, unknown>>({ type, ...rest }) as unknown as EventShape;
  const traced = { name: label, attributes, traceparent: maybeLabel };
  const verdict = { outcome: label, failed: flag };
  return {
    operation: shape({ input: fields(traced), outcome: fields({ ...verdict, attributes }), timing: maybeTiming }),
    finished: shape({
      input: fields({ kind: matching(/^[a-z][a-z0-9_.-]{0,63}$/, 'a lower-case kind name'), ...traced }),
      outcome: fields(verdict), timing: timed,
    }),
    request: shape({
      input: fields({ method: label, path: routeName }),
      outcome: fields({ statusCode: finite, routePattern: routeName, failed: optional(flag), outcome: maybeLabel }), requestId: maybeLabel, timing: maybeTiming,
    }),
    db: shape({ input: fields({ system: label }), outcome: fields({ operation: label, table: maybeLabel, error: maybeLabel }), timing: maybeTiming }),
    outbound: shape({ input: fields({ method: label, url: outboundUrl }), spanContext, outcome: fields({ statusCode: maybeNumber, error: optional(outboundError), reason: optional(cleanText(96)) }), timing: maybeTiming }),
    agent: shape({
      input: fields({ runId: label }),
      options: fields({ traceparent: maybeLabel, agentName: maybeLabel }),
      outcome: fields({
        status: oneOf(['succeeded', 'failed', 'canceled', 'interrupted', 'abandoned']), error: maybeLabel,
        usage: optional(fields({ inputTokens: maybeNumber, outputTokens: maybeNumber })),
      }),
      timing: maybeTiming,
    }),
    error: shape({
      error: browserError, activity: optional(value => admittedActivity(value, allowsActivity)),
      context: fields({ operation: label, attributes, level: optional(oneOf(['warning', 'error'])), incidentId }),
    }),
    metric: shape({
      input: fields({ name: label, value: finite }),
      options: fields({ kind: optional(oneOf(['counter', 'gauge', 'histogram'])), unit: maybeLabel, attributes }),
    }),
    page_paint: shape({ paint }),
  };
}

/** @returns The batch without the events of a kind this server does not know, or throws before any
 * of it is recorded. */
export function batchCheck(now: () => number, app = 'browser', labels?: BrowserActivityLabels): Check<readonly BrowserEvent[]> {
  const shapes = eventShapes(now, checkedAttributes(app), activityLabels(labels));
  return (value, at) => {
    if (!Array.isArray(value) || value.length > browserObservabilityBatchSize) {
      return refuse(at, `a list of at most ${browserObservabilityBatchSize} events`);
    }
    return value.flatMap((event: unknown, index) => {
      const here = `${at}[${index}]`;
      const { type } = plainObject(event, here);
      if (typeof type !== 'string') return refuse(`${here}.type`, 'an event type');
      // A newer page may send a kind this server does not know; the rest of its batch still counts.
      // Own keys only, so a name such as `constructor` is unknown too.
      return Object.hasOwn(shapes, type) ? [shapes[type as BrowserEvent['type']](event, here)] : [];
    });
  };
}
