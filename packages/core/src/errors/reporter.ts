/**
 * @file The one incident path. A boundary (route, tool, job, IPC handler, run) hands a caught value
 * to the reporter. A refusal (an error the scope's catalog bindings name) becomes its code and
 * words, with no incident. Anything else is an incident: one error ID, one host record, one tracker
 * report, and the caller gets the boundary's own fallback words with the ID.
 *
 * Explicit occurrence tokens and receipts let a failure keep its ID across boundaries.
 * Every dependency is a port the host passes; there is no
 * optional sink, so an incident cannot be dropped for lack of wiring. Nothing here throws: a failing ID, clock, catalog, logger or
 * tracker port must not replace the failure being reported; its adapter blanks secrets before anything leaves the process.
 */
import { ClientFacingError } from '../contracts/server/client-facing-error.js';
import { isNoopObservabilityPort } from '../contracts/observability.js';
import type { ObservabilityPort, OperationAttributes, OperationTracker, OperationTrackingOutcome } from '../contracts/observability.js';
import { statusForError, type ServerApiError } from '../contracts/server/api-error.js';
import { createErrorDescriber, describeErrorForLog, describeErrorParts, type ErrorDescriber } from '../model-facing-tool-errors.js';
import type { IdGenerator } from '../primitives/ids.js';
import type { Logger } from '../primitives/logger.js';
import { toIsoDateTime, type Clock } from '../primitives/time.js';
import { redactSecrets } from '../redact.js';
import { isAbortError } from '../text/is-abort-error.js';
import { type SecretRedactionOptions } from '../redaction-patterns.js';
import type { UserFacingError } from '../user-facing-error.js';
import type { ApprovedCause } from './approved-cause.js';
import type { ErrorCatalog, ErrorMatch } from './catalog.js';
import { discloseIncident, type ErrorAudience } from './disclosure.js';
import { mintToolErrorId, UNAVAILABLE_ERROR_ID } from './error-id.js';
import { runInTracker, settleTracker, startTrackedLifecycle } from './idioms.js';
import { describeThrownValue } from './incident-text.js';
import { interpolateSentence } from './sentences.js';

export interface ErrorReporterPorts {
  /** Returns a finished error ID. Hosts mint `ERR-XXXX-XXXX-XXXX-XXXX`, the one shape a reader can recover from plain text. */
  readonly ids: IdGenerator;
  readonly clock: Clock;
  /** Receives the operator-only incident record. */
  readonly logger: Pick<Logger, 'warn' | 'error'>;
  readonly observability: Pick<ObservabilityPort, 'reportError'>;
  readonly catalog: ErrorCatalog;
  readonly versions: { readonly app: string; readonly jini: string };
}
/** Options of {@link createErrorReporter}. */
export interface ErrorReporterOptions {
  /** The host's redaction policy and standing exact secrets, applied to every record. */
  readonly redaction?: SecretRedactionOptions;
  /** A reporter bound to one request, run, or job may share this token across its boundaries. */
  readonly occurrence?: object;
  /** Cryptographic entropy for a stand-in ID when the ID port fails, so each failure still gets its own
   * reference. Core reads no ambient random source: without this the record carries `UNAVAILABLE_ERROR_ID`. */
  readonly randomHex?: (required: { bytes: number }) => string;
}
interface IncidentDetails { label: string; time: string | undefined }

class IncidentReceipt {
  readonly errorId: string;
  readonly #details: IncidentDetails;

  constructor({ errorId, details }: { errorId: string; details: IncidentDetails }) {
    this.errorId = errorId;
    this.#details = details;
    Object.freeze(this);
  }

  get label(): string { return this.#details.label; }
  get time(): string | undefined { return this.#details.time; }
}

export interface DescribeFailureOptions {
  readonly occurrence?: object;
  readonly receipt?: IncidentReceipt;
  /** Reuse an ID the boundary already minted, so one failure keeps one ID. */
  readonly errorId?: string;
  /** Defaults to `'anonymous'`. Set it only after authentication (and, for `'authorized'`, this operation's permission check) has passed. */
  readonly audience?: ErrorAudience;
  readonly approvedCause?: ApprovedCause;
  /** Secrets known to this call (a token the request carried), blanked wherever they appear. */
  readonly exactSecrets?: readonly string[];
  /** Fixed labels for the incident record and report (`http.route: '/runs/:id'`). Values that are not short fixed-shape labels are dropped. */
  readonly attributes?: OperationAttributes;
}
export interface RecordFailureOptions {
  readonly occurrence?: object;
  readonly receipt?: IncidentReceipt;
  readonly errorId?: string;
  readonly level?: 'warning' | 'error';
  readonly exactSecrets?: readonly string[];
  /** `'skip'` is for a failure the caller caused and was told about (a rate-limit refusal on an
   *  anonymous surface): without it, unauthenticated requests could drive unbounded third-party
   *  reports. The host record is still written. Its callers are a reviewed list in
   *  `scripts/check-error-disclosure-callers.ts` (run by `pnpm guard`); a host keeps its own. */
  readonly tracker?: 'report' | 'skip';
  /** The error describes a missing cause and may be upgraded when that cause is reported. */
  readonly synthetic?: boolean;
  /** Fixed labels for the record and report; see {@link DescribeFailureOptions.attributes}. */
  readonly attributes?: OperationAttributes;
}
export interface DescribedFailure {
  readonly receipt?: IncidentReceipt;
  readonly kind: 'refusal' | 'incident';
  readonly status: number;
  readonly error: ServerApiError;
  /** An incident's Copy-details block, for a signed-in caller only. */
  readonly failure?: UserFacingError;
}
export interface ErrorReporter {
  /** Refusal → its code and words. Anything else → an incident: one ID, one host record, one tracker report. Never throws. */
  describe(required: { error: unknown; step: string; scope: string; fallback: { readonly message: string; readonly action: string }; operation: string; tracker: OperationTracker }, optional?: DescribeFailureOptions): DescribedFailure;
  /** A failure nobody is shown (job, cleanup, IPC handler): host record and tracker only. Never throws. */
  record(required: { error: unknown; step: string; operation: string; tracker?: OperationTracker }, optional?: RecordFailureOptions): { errorId: string; readonly receipt?: IncidentReceipt };
  /** Apply the reporter's standing policy before starting an operation. */
  operationAttributes?(required: { attributes: OperationAttributes | undefined }, optional?: Pick<DescribeFailureOptions, 'exactSecrets'>): OperationAttributes | undefined;
}

/** UI hosts record action failures and can optionally describe them for display. */
export type ActionFailureReporter = Pick<ErrorReporter, 'record'> & Partial<Pick<ErrorReporter, 'describe'>>;

export { UNAVAILABLE_ERROR_ID } from './error-id.js';

/** Validate an incident reference carried by an upstream transport. */
export function isIncidentId(value: unknown): value is string {
  return typeof value === 'string' && /^ERR-[a-f0-9]{4}(?:-[a-f0-9]{4}){3}(?![\s\S])/i.test(value);
}

/** Attach a known incident reference to boundary-owned copy. */
export function formatIncidentCopy({ message, reference }: { message: string; reference: string | undefined }): string {
  // The placeholder means no incident was recorded, so there is nothing to quote.
  return reference === undefined || reference === UNAVAILABLE_ERROR_ID ? message : `${message} (error ${reference})`;
}

/**
 * Record a failure at a boundary that returns plain text, such as a job result or UI state.
 * Use this only for an unknown or unsafe failure: a typed, caller-safe refusal answers with its own
 * message and records nothing. With no usable reference the plain message is returned, never an
 * all-zero id.
 */
export function recordFailureCopy(
  { error, step, operation, message }: { error: unknown; step: string; operation: string; message: string },
  { reporter }: { readonly reporter?: Pick<ErrorReporter, 'record'> | undefined } = {},
): string {
  return recordFailureOutcome({ error, step, operation, message }, { reporter }).copy;
}

/**
 * Record a failure once and return both the user copy and the reference, so a boundary that also
 * needs the reference (a structured field, a rethrown error) carries it instead of recording again.
 * `reference` is `undefined` when none could be obtained; the copy is then the plain message.
 */
export function recordFailureOutcome(
  { error, step, operation, message }: { error: unknown; step: string; operation: string; message: string },
  { reporter }: { readonly reporter?: Pick<ErrorReporter, 'record'> | undefined } = {},
): { readonly copy: string; readonly reference: string | undefined } {
  const reference = tryRecordFailureReference({ error, step, operation }, { reporter });
  return { copy: formatIncidentCopy({ message, reference }), reference };
}

/**
 * Record a failure when the output has its own separate reference field. Falls back to
 * `UNAVAILABLE_ERROR_ID` because that field is required; never interpolate this value into user
 * copy, use `recordFailureCopy` or `tryRecordFailureReference` there.
 */
export function recordFailureReference(
  { error, step, operation }: { error: unknown; step: string; operation: string },
  { reporter }: { readonly reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): string {
  return tryRecordFailureReference({ error, step, operation }, { reporter }) ?? UNAVAILABLE_ERROR_ID;
}

/** Record a failure when its presentation may omit an unavailable reference. */
export function tryRecordFailureReference(
  { error, step, operation }: { error: unknown; step: string; operation: string },
  { reporter }: { reporter?: ActionFailureReporter | undefined } = {},
): string | undefined {
  // An older host may have no reporter, and a host adapter may throw while recording.
  try {
    const reference = reporter?.record({ error, step, operation }).errorId;
    return reference === UNAVAILABLE_ERROR_ID ? undefined : reference;
  } catch { /* Keep the fixed answer usable. */ }
  return undefined;
}

/** Use catalog copy for a refusal and boundary-owned copy for an incident. */
export function describeActionFailureCopy(
  { error, step, operation, message }: { error: unknown; step: string; operation: string; message: string },
  { reporter, includeRefusalCode = false }: { reporter?: ActionFailureReporter | undefined; includeRefusalCode?: boolean } = {},
): string {
  const failure = attempt({ read: () => reporter?.describe?.({
    error, step, operation, scope: operation.split('.', 1)[0]!, tracker: NOOP_OPERATION_TRACKER,
    fallback: { message, action: '' },
  }), fallback: undefined });
  if (failure?.kind === 'refusal') {
    const { code, message: refusal } = failure.error;
    return includeRefusalCode ? '[' + code + '] ' + refusal : refusal;
  }
  // A classified incident already has an owner. Record only when the port did not classify it.
  // Classification already reports incidents when the host supports it.
  // Both paths carry the ID directly, including when a host omits a receipt.
  const reference = failure ? failure.error.requestId ?? failure.receipt?.errorId
    : tryRecordFailureReference({ error, step, operation }, { reporter });
  return formatIncidentCopy({ message, reference: reference === UNAVAILABLE_ERROR_ID ? undefined : reference });
}

const MAX_RECORD_TEXT = 8192;
const MAX_PARAM_TEXT = 128;
const MAX_CAUSES = 3;
/** One short fixed-shape label: route patterns, dotted names, ids. `?`, `=`, `&`, spaces and quotes are
 * outside it, so a raw URL with a query, a body field or free text cannot pass. It does not redact. */
const ATTRIBUTE_VALUE = /^[\w.:/-]{1,128}$/;
const ATTRIBUTE_NAME = /^[\w.-]{1,64}$/;
// Attributes become provider-side indexed fields; a bounded count keeps one incident from fanning out.
const MAX_ATTRIBUTES = 16;

interface ReporterContext {
  readonly ports: ErrorReporterPorts; readonly redaction: SecretRedactionOptions; readonly describer: ErrorDescriber;
  readonly occurrence: object | undefined;
  readonly randomHex: ErrorReporterOptions['randomHex'];
  readonly reported: WeakMap<object, WeakMap<object, IncidentReceipt>>;
  readonly reporting: WeakMap<object, IncidentReceipt>;
}
interface Incident { readonly errorId: string; readonly label: string; readonly time?: string | undefined }

function redactionFor({ context, exactSecrets }: { context: ReporterContext; exactSecrets?: readonly string[] | undefined }): SecretRedactionOptions {
  // Whole fields are redacted before they are cut. This is the reply's policy: a refusal can name the address
  // a person just typed. What is written down uses `recordedRedactionFor`.
  return { redactPii: false, ...context.redaction, exactSecrets: [...(context.redaction.exactSecrets ?? []), ...(exactSecrets ?? [])] };
}

/** The policy for the host record and its attributes: contact details are masked there as well. */
function recordedRedactionFor(required: { context: ReporterContext; exactSecrets?: readonly string[] | undefined }): SecretRedactionOptions {
  return { ...redactionFor(required), redactPii: true };
}

/** The non-empty exact secrets of a merged policy; the policy type admits blank entries a caller may pass. */
function knownSecrets({ redaction }: { redaction: SecretRedactionOptions }): string[] {
  return (redaction.exactSecrets ?? []).filter((secret): secret is string => typeof secret === 'string' && secret.length > 0);
}

function attempt<Value>({ read, fallback }: { read: () => Value; fallback: Value }): Value {
  try { return read(); } catch { return fallback; }
}

/** Labels of up to three causes, nearest first: class and listed code only. */
function causeLabels({ error, describer }: { error: unknown; describer: ErrorDescriber }): string[] {
  const labels: string[] = [];
  let current: unknown = error;
  while (labels.length < MAX_CAUSES && current instanceof Error && current.cause !== undefined) {
    current = current.cause;
    labels.push(headLabel({ error: current, describer }));
  }
  return labels;
}

function headLabel({ error, describer }: { error: unknown; describer: ErrorDescriber }): string {
  const parts = describer.describeErrorParts({ err: error });
  return parts.code === undefined ? parts.label : `${parts.label}(${parts.code})`;
}

function reportToTracker(required: {
  context: ReporterContext; incident: Incident; operation: string; tracker?: OperationTracker | undefined; error: unknown; level: 'warning' | 'error';
  exactSecrets: readonly string[]; attributes: OperationAttributes | undefined; synthetic: boolean | undefined;
}): void {
  const { context, incident, operation, tracker, error, level, exactSecrets, attributes, synthetic } = required;
  if (isNoopObservabilityPort(context.ports.observability as ObservabilityPort)) return;
  const lost = (reason: 'declined' | 'failed', trackerError?: unknown): void => {
    attempt({ fallback: undefined, read: () => context.ports.logger.warn(
      { message: `[incident] the tracker did not accept the report for error ${incident.errorId}` },
      { meta: { errorId: incident.errorId, reason, ...(reason === 'failed' ? { tracker: describeErrorForLog({ err: trackerError }) } : {}) } }) });
  };
  const trace = attempt({ read: () => tracker?.traceIds?.(), fallback: undefined });
  try {
    const sent = context.ports.observability.reportError({
      error,
      context: { operation, level, incidentId: incident.errorId, label: incident.label, ...(trace === undefined ? {} : { trace }),
        ...(attributes === undefined ? {} : { attributes }), ...(exactSecrets.length === 0 ? {} : { exactSecrets }),
        ...(synthetic ? { synthetic } : {}) },
    });
    if (sent === false) lost('declined');
    else if (sent !== undefined && sent !== true) {
      void Promise.resolve(sent).then(value => { if (value === false) lost('declined'); }, error => lost('failed', error));
    }
  } catch (trackerError) {
    lost('failed', trackerError);
  }
}

function isObjectLike(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function admissibleValue({ value, redaction, secrets }: { value: unknown; redaction: SecretRedactionOptions; secrets: readonly string[] }): boolean {
  // OperationAttributes admits strings and numbers only, so a boolean or object is dropped here too.
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && ATTRIBUTE_VALUE.test(value) && isSafeLabel({ value, redaction, secrets });
}

function isSafeLabel({ value, redaction, secrets }: { value: string; redaction: SecretRedactionOptions; secrets: readonly string[] }): boolean {
  // The shape check does not redact: `[\w.:/-]` still fits a bearer token. A value holding a known
  // exact secret, or one the redactor would change (a recognised token shape), is dropped whole.
  // The redactor also blanks exact secrets; the explicit check states the rule without depending on
  // how the redactor matches them.
  return !secrets.some(secret => value.includes(secret)) && redactSecrets({ input: value }, redaction) === value;
}

/** The attributes allowed into a record and a report, or undefined so the field is omitted entirely. */
function admitAttributes({ attributes, redaction }: { attributes: OperationAttributes | undefined; redaction: SecretRedactionOptions }): OperationAttributes | undefined {
  if (attributes === undefined) return undefined;
  const secrets = knownSecrets({ redaction });
  const accepted: Array<[string, string | number]> = [];
  for (const [name, value] of attempt({ read: () => Object.entries(attributes), fallback: [] as Array<[string, unknown]> })) {
    if (accepted.length >= MAX_ATTRIBUTES) break;
    if (!ATTRIBUTE_NAME.test(name) || !isSafeLabel({ value: name, redaction, secrets })) continue;
    if (admissibleValue({ value, redaction, secrets })) accepted.push([name, value as string | number]);
  }
  return accepted.length === 0 ? undefined : Object.freeze(Object.fromEntries(accepted));
}

function incidentsFor({ context, occurrence }: { context: ReporterContext; occurrence: object | undefined }): WeakMap<object, IncidentReceipt> | undefined {
  if (occurrence === undefined) return undefined;
  const existing = context.reported.get(occurrence);
  if (existing) return existing;
  const incidents = new WeakMap<object, IncidentReceipt>();
  context.reported.set(occurrence, incidents);
  return incidents;
}

function withReceipt<T extends object>(result: T, incident: IncidentReceipt): T & { readonly receipt: IncidentReceipt } {
  // Process-local provenance travels by explicit hand-off and stays out of the wire response.
  return Object.defineProperty(result, 'receipt', { value: incident }) as T & { readonly receipt: IncidentReceipt };
}

function writeHostRecord(required: {
  context: ReporterContext; error: unknown; incident: Incident; step: string; level: 'warning' | 'error';
  redaction: SecretRedactionOptions; attributes: OperationAttributes | undefined;
}): void {
  const { context, error, incident, step, level, redaction, attributes } = required;
  const { ports, describer } = context;
  const { errorId, label, time } = incident;
  const diagnostic = redactSecrets({ input: describeThrownValue({ value: error }) }, redaction).slice(0, MAX_RECORD_TEXT);
  const meta = {
    errorId, step, label, causes: attempt({ read: () => causeLabels({ error, describer }), fallback: [] }),
    appVersion: ports.versions.app, jiniVersion: ports.versions.jini, ...(time === undefined ? {} : { time }), diagnostic,
    ...(attributes === undefined ? {} : { attributes }),
  };
  attempt({ fallback: undefined, read: () => ports.logger[level === 'warning' ? 'warn' : 'error']({ message: `[incident] ${step} failed (error ${errorId})` }, { meta }) });
}

interface IncidentInput {
  context: ReporterContext;
  error: unknown;
  step: string;
  operation: string;
  tracker?: OperationTracker | undefined;
}

function recordIncident(required: IncidentInput, optional: RecordFailureOptions = {}): IncidentReceipt {
  const { context, error } = required;
  if (optional.receipt instanceof IncidentReceipt) return optional.receipt;
  const key = isObjectLike(error) ? error : undefined;
  const incidents = incidentsFor({ context, occurrence: optional.occurrence ?? context.occurrence });
  const prior = key === undefined ? undefined : context.reporting.get(key) ?? incidents?.get(key);
  if (prior !== undefined) return prior;
  const errorId = optional.errorId ?? newIncidentId(context);
  const details: IncidentDetails = { label: 'Error', time: undefined };
  const incident = new IncidentReceipt({ errorId, details });
  publishIncident({ input: required, key, incidents, incident, details }, optional);
  return incident;
}

/** A failing ID port must not give unrelated incidents one shared ID, so another is minted here. */
function newIncidentId({ ports, randomHex }: ReporterContext): string {
  return attempt<string | undefined>({ read: () => ports.ids.newId(), fallback: undefined }) ?? standInId({ randomHex });
}

function standInId({ randomHex }: Pick<ReporterContext, 'randomHex'>): string {
  if (randomHex === undefined) return UNAVAILABLE_ERROR_ID;
  return attempt({ read: () => mintToolErrorId({ randomHex }), fallback: UNAVAILABLE_ERROR_ID });
}

/** Keep the incident visible to a reentrant sink while the host record and tracker copy are written. */
function publishIncident(
  { input, key, incidents, incident, details }: {
    input: IncidentInput;
    key: object | undefined;
    incidents: WeakMap<object, IncidentReceipt> | undefined;
    incident: IncidentReceipt;
    details: IncidentDetails;
  },
  optional: RecordFailureOptions,
): void {
  const { context, error } = input;
  if (key !== undefined) {
    incidents?.set(key, incident);
    context.reporting.set(key, incident);
  }
  try {
    details.label = attempt({ read: () => headLabel({ error, describer: context.describer }), fallback: 'Error' });
    details.time = attempt<string | undefined>({ read: () => toIsoDateTime({ epochMs: context.ports.clock.nowMs() }), fallback: undefined });
    writeIncident({ ...input, incident }, optional);
  } finally {
    if (key !== undefined) context.reporting.delete(key);
  }
}

function writeIncident(required: IncidentInput & { incident: Incident }, optional: RecordFailureOptions): void {
  const { context, error, incident } = required;
  const redaction = recordedRedactionFor({ context, exactSecrets: optional.exactSecrets });
  const step = redactSecrets({ input: required.step }, redaction).slice(0, 512);
  const level = optional.level ?? 'error';
  const attributes = admitAttributes({ attributes: optional.attributes, redaction });
  writeHostRecord({ context, error, incident, step, level, redaction, attributes });
  if (optional.tracker !== 'skip') {
    reportToTracker({ context, incident, operation: required.operation, tracker: required.tracker, error, level, exactSecrets: knownSecrets({ redaction }), attributes, synthetic: optional.synthetic });
  }
}

function redactedParams({ params, redaction }: { params: Readonly<Record<string, string | number>>; redaction: SecretRedactionOptions }): Record<string, string | number> {
  return Object.fromEntries(Object.entries(params).map(([name, value]) =>
    [name, typeof value === 'number' ? value : redactSecrets({ input: value }, redaction).slice(0, MAX_PARAM_TEXT)]));
}

function refusalMessage(
  required: { match: ErrorMatch; fallback: { message: string }; audience: ErrorAudience }, _optional: Record<string, never> = {},
): { kind: 'text'; message: string } | { kind: 'sentence'; sentence: NonNullable<ErrorMatch['sentence']> } {
  const { match, fallback, audience } = required;
  if (match.sentence?.audience === 'authorized' && audience !== 'authorized') return { kind: 'text', message: fallback.message };
  switch (match.mode) {
    case 'own-message':
      // Injected catalogs may supply the original exception text.
      return { kind: 'text', message: fallback.message };
    case 'fixed':
      return { kind: 'text', message: match.message ?? fallback.message };
    case 'sentence':
      return match.sentence === undefined ? { kind: 'text', message: fallback.message } : { kind: 'sentence', sentence: match.sentence };
  }
}

/** The wire error of a refusal. Words a sentence reserves for authorised callers are replaced by the boundary's fallback words. */
function refusalError(required: { match: ErrorMatch; fallback: { readonly message: string }; audience: ErrorAudience; redaction: SecretRedactionOptions }): ServerApiError {
  const { match, fallback, audience, redaction } = required;
  const { sentence } = match;
  const base = { code: match.code, ...(sentence === undefined ? {} : { retryable: sentence.retryable }) };
  const selected = refusalMessage({ match, fallback, audience });
  if (selected.kind === 'text') return { ...base, message: selected.message };
  const params = redactedParams({ params: match.params ?? {}, redaction });
  const message = interpolateSentence({ text: selected.sentence.message }, { params });
  return Object.keys(params).length === 0 ? { ...base, message } : { ...base, message, details: { params } };
}

function refusal(required: { context: ReporterContext; error: unknown; scope: string; fallback: { readonly message: string }; audience: ErrorAudience; exactSecrets?: readonly string[] | undefined }): DescribedFailure | undefined {
  const { context, error } = required;
  const { catalog } = context.ports;
  // An already-classified carrier: our own code built it, naming the exact error it chose to disclose.
  if (error instanceof ClientFacingError) {
    const carried = error.apiError;
    return { kind: 'refusal', status: catalog.statusFor({ error: carried }) ?? statusForError({ error: carried }), error: carried };
  }
  const match = attempt<ErrorMatch | undefined>({ read: () => catalog.match({ error, scope: required.scope }), fallback: undefined });
  if (match === undefined) return undefined;
  const wire = refusalError({ match, fallback: required.fallback, audience: required.audience, redaction: redactionFor({ context, exactSecrets: required.exactSecrets }) });
  return { kind: 'refusal', status: match.sentence?.status ?? statusForError({ error: wire }), error: wire };
}

function recordOptionsOf(optional: DescribeFailureOptions): RecordFailureOptions {
  const { occurrence, receipt } = optional;
  return { ...(occurrence === undefined ? {} : { occurrence }), ...(receipt === undefined ? {} : { receipt }), ...(optional.exactSecrets === undefined ? {} : { exactSecrets: optional.exactSecrets }), ...(optional.attributes === undefined ? {} : { attributes: optional.attributes }) };
}

function describeFailure(
  required: { context: ReporterContext; error: unknown; step: string; scope: string; fallback: { readonly message: string; readonly action: string }; operation: string; tracker: OperationTracker },
  optional: DescribeFailureOptions = {},
): DescribedFailure {
  const { context } = required;
  const audience = optional.audience ?? 'anonymous';
  const refused = attempt({ read: () => refusal({ context, error: required.error, scope: required.scope, fallback: required.fallback, audience, exactSecrets: optional.exactSecrets }), fallback: undefined });
  if (refused !== undefined) return refused;
  // Trusted callers may already have the ID through the authenticated upstream protocol.
  const incident: Incident = optional.receipt instanceof IncidentReceipt ? optional.receipt : optional.errorId === undefined
    ? recordIncident({ context, error: required.error, step: required.step, operation: required.operation, tracker: required.tracker }, recordOptionsOf(optional))
    : { errorId: optional.errorId, label: attempt({ read: () => headLabel({ error: required.error, describer: context.describer }), fallback: 'Error' }) };
  const failure = attempt({ fallback: undefined, read: () => discloseIncident(
    { audience, step: required.step, label: incident.label, errorId: incident.errorId, fallback: required.fallback, versions: context.ports.versions },
    { redaction: redactionFor({ context, exactSecrets: optional.exactSecrets }), ...(optional.approvedCause === undefined ? {} : { approvedCause: optional.approvedCause }), ...(incident.time === undefined ? {} : { time: incident.time }) }) });
  const response = incidentResponse({ fallback: required.fallback, errorId: incident.errorId, ...(failure === undefined ? {} : { failure }) });
  return incident instanceof IncidentReceipt ? withReceipt(response, incident) : response;
}

/**
 * Builds the host's reporter. `fallback` is required at every `describe` call, so the reporter has
 * no default sentence and cannot emit a generic one.
 * @example reporter.describe({ error, step: 'Export site', scope: 'site-export', fallback: { message: 'The site export could not be completed.', action: 'Try the export again.' } }, { audience: 'signed-in' })
 * @complexity O(bindings in the scope) for a refusal; O(size of the error text) for an incident (redaction).
 */
export function createErrorReporter(required: ErrorReporterPorts, optional: ErrorReporterOptions = {}): ErrorReporter {
  // The catalog's codes and labelled classes extend what a record may name; a catalog whose
  // vocabulary cannot be read still leaves the built-in describer.
  const describer = attempt<ErrorDescriber>({ read: () => createErrorDescriber(required.catalog.describerVocabulary()), fallback: { describeErrorParts, describeErrorForLog } });
  const context: ReporterContext = { ports: required, redaction: optional.redaction ?? {}, describer, occurrence: optional.occurrence, randomHex: optional.randomHex, reported: new WeakMap(), reporting: new WeakMap() };
  return {
    describe: (args, options = {}) => describeFailure({ context, ...args }, options),
    record: (args, options = {}) => {
      const incident = recordIncident({ context, ...args }, options);
      return withReceipt({ errorId: incident.errorId }, incident);
    },
    operationAttributes: ({ attributes }, options = {}) => admitAttributes({ attributes, redaction: recordedRedactionFor({ context, exactSecrets: options.exactSecrets }) }),
  };
}

/* ---------- the operation lifecycle ---------- */

/** How one operation ended: the fixed label, whether it counts as a failure, and fixed end labels. */
export type OperationVerdict = {
  readonly outcome: 'completed' | 'refused' | 'failed' | 'cancelled';
  readonly failed: boolean;
  readonly attributes?: OperationAttributes;
};
/** What {@link runOperation} returns: the value, a described failure, or a cancellation nobody is told about. */
export type OperationRunResult<T> =
  | { ok: true; value: T; verdict: OperationVerdict }
  | { ok: false; failure: DescribedFailure; verdict: OperationVerdict }
  | { ok: false; cancelled: true; verdict: OperationVerdict };

/** Stands in when no tracker is wired or the host's tracker could not start one. Shared and frozen: it holds nothing. */
export const NOOP_OPERATION_TRACKER: OperationTracker = Object.freeze({ run: <T>(fn: () => T): T => fn(), end: (): void => {} });
const COMPLETED: OperationVerdict = Object.freeze({ outcome: 'completed', failed: false });

/**
 * Starts one operation's tracker. A missing port, a throwing `trackOperation` or one that returns
 * something other than a tracker (a promise, nothing) gives the noop tracker: telemetry failing must
 * never stop the work it would have described. A pure helper, imported directly; not a port.
 * @example const tracker = startOperation({ observability, name: 'tool.call', attributes: { 'tool.id': id } });
 */
export function startOperation(
  required: { observability?: Pick<ObservabilityPort, 'trackOperation'> | undefined; name: string; attributes?: OperationAttributes | undefined },
  optional: Pick<DescribeFailureOptions, 'exactSecrets'> = {},
): OperationTracker {
  const { observability, name, attributes } = required;
  if (observability === undefined) return NOOP_OPERATION_TRACKER;
  const safe = admitAttributes({ attributes, redaction: { exactSecrets: optional.exactSecrets ?? [] } });
  return startTrackedLifecycle({ start: () => observability.trackOperation({ name, ...(safe === undefined ? {} : { attributes: safe }) }) },
    { requireScope: true }) ?? NOOP_OPERATION_TRACKER;
}

// Trackers already ended. A tracker belongs to one operation, so "once per tracker" is "once per operation".
// Weak, so ended trackers are freed; the shared noop trackers end as no-ops, so marking them changes nothing.
const endedTrackers = new WeakSet<object>();

/**
 * Ends a tracker exactly once: a second call is a no-op, and a throwing `end` is contained, because
 * the operation's result is already decided and telemetry must not change it. Takes the core outcome
 * shape, so a feature's own labels (`timed-out`, `denied`) keep their names.
 * @example endOnce({ tracker, verdict: { outcome: 'timed-out', failed: true } });
 */
export function endOnce(required: { tracker: OperationTracker; verdict: OperationTrackingOutcome }, _optional: Record<string, never> = {}): void {
  const { tracker, verdict } = required;
  if (endedTrackers.has(tracker)) return;
  endedTrackers.add(tracker);
  settleTracker({ end: () => tracker.end(verdict) });
}

/** Trace work without classifying it as an incident here: the caller still owns failure reporting. */
export async function runTracedOperation<T>(
  { observability, name, work }: { observability?: Pick<ObservabilityPort, 'trackOperation'> | undefined; name: string; work: (tracker: OperationTracker) => Promise<T> },
  { completed, failed }: { completed?: (value: T) => OperationTrackingOutcome; failed?: (error: unknown) => OperationTrackingOutcome | undefined } = {},
): Promise<T> {
  const tracker = startOperation({ observability, name });
  try {
    const value = await runInTracker({ tracker, work: () => work(tracker) });
    endOnce({ tracker, verdict: completed?.(value) ?? COMPLETED });
    return value;
  } catch (error) {
    // A verdict callback cannot replace the work's rejection.
    const verdict = attempt({ read: () => failed?.(error), fallback: undefined });
    endOnce({ tracker, verdict: verdict ?? { outcome: 'failed', failed: true } });
    throw error;
  }
}

/** Keep the ID in the words too, so consumers that retain only a message still receive it. */
function incidentResponse({ fallback, errorId = UNAVAILABLE_ERROR_ID, failure }: { fallback: { readonly message: string; readonly action: string }; errorId?: string; failure?: UserFacingError }): DescribedFailure {
  return { kind: 'incident', status: 500, error: { code: 'INTERNAL_ERROR', message: formatIncidentCopy({ message: `${fallback.message} ${fallback.action}`, reference: errorId }), requestId: errorId }, ...(failure === undefined ? {} : { failure }) };
}

interface RunOperationRequired<T> {
  deps: { reporter: ErrorReporter; observability?: Pick<ObservabilityPort, 'trackOperation'> | undefined };
  operation: string; scope: string; step: string; fallback: { readonly message: string; readonly action: string };
  work: () => Promise<T>; attributes?: OperationAttributes;
  /** Judges a resolved value (a returned refusal is not a completion). Defaults to `completed`. */
  classify?: (value: T) => OperationVerdict;
  /** Claims a thrown value as a cancellation (a client that went away). Only a `cancelled` answer is honoured. */
  settle?: (error: unknown) => OperationVerdict | undefined;
  /** The caller's own cancel signal, also handed to the work. Once it has aborted, a throw that is that
   * abort ends the operation `cancelled` with nothing reported. Any other throw is still a failure. */
  signal?: AbortSignal | undefined;
}

const CANCELLED: OperationVerdict = Object.freeze({ outcome: 'cancelled', failed: false });

/** Both parts are needed: a timeout inside the work throws an abort while the caller still waits, and
 * work can break for its own reasons after the caller left. */
function abortVerdict({ signal, error }: { signal: AbortSignal | undefined; error: unknown }): OperationVerdict | undefined {
  if (signal === undefined || !signal.aborted) return undefined;
  const causedByAbort = error instanceof Error && error.cause !== undefined && error.cause === signal.reason;
  return error === signal.reason || causedByAbort || isAbortError({ error }) ? CANCELLED : undefined;
}

function settleThrown<T>(required: { run: RunOperationRequired<T>; tracker: OperationTracker; error: unknown }, optional: DescribeFailureOptions): OperationRunResult<T> {
  const { run, tracker, error } = required;
  const settled = attempt<OperationVerdict | undefined>({ fallback: undefined, read: () => run.settle?.(error) });
  // Only cancellation may skip the reporter. Any other answer is ignored, so a settle hook cannot
  // relabel an incident as a refusal and hide it from the host record.
  const cancelled = settled?.outcome === 'cancelled' ? settled
    : attempt<OperationVerdict | undefined>({ fallback: undefined, read: () => abortVerdict({ signal: run.signal, error }) });
  if (cancelled !== undefined) return { ok: false, cancelled: true, verdict: cancelled };
  const { reporter } = run.deps;
  const options = optional.attributes === undefined && run.attributes !== undefined ? { ...optional, attributes: run.attributes } : optional;
  const failure = attempt({ fallback: incidentResponse({ fallback: run.fallback }),
    read: () => reporter.describe({ error, operation: run.operation, scope: run.scope, step: run.step, fallback: run.fallback, tracker }, options) });
  const failed = failure.kind === 'incident';
  return { ok: false, failure, verdict: { outcome: failed ? 'failed' : 'refused', failed } };
}

/** The verdict of a resolved value. A throwing classifier leaves the value standing (the work did
 * finish and must not be retried) and is itself recorded, so the bug is visible to the operator. */
function classifyValue<T>(required: { run: RunOperationRequired<T>; tracker: OperationTracker; value: T }): OperationVerdict {
  const { run, tracker, value } = required;
  if (run.classify === undefined) return COMPLETED;
  try {
    return run.classify(value);
  } catch (error) {
    attempt({ fallback: undefined, read: () => run.deps.reporter.record({ error, step: `${run.step} (judge the result)`, operation: run.operation, tracker }) });
    return COMPLETED;
  }
}

async function settleWork<T>(required: { run: RunOperationRequired<T>; tracker: OperationTracker }, optional: DescribeFailureOptions): Promise<OperationRunResult<T>> {
  const { run, tracker } = required;
  let value: T;
  try {
    value = await runInTracker({ tracker, work: run.work });
  } catch (error) {
    return settleThrown({ run, tracker, error }, optional);
  }
  return { ok: true, value, verdict: classifyValue({ run, tracker, value }) };
}

function operationAttributes(
  { reporter, attributes }: { reporter: ErrorReporter; attributes: OperationAttributes | undefined },
  optional: DescribeFailureOptions,
): OperationAttributes | undefined {
  return attempt({
    read: () => reporter.operationAttributes === undefined
      ? admitAttributes({ attributes, redaction: { exactSecrets: optional.exactSecrets ?? [] } })
      : reporter.operationAttributes({ attributes }, optional),
    fallback: undefined,
  });
}

/**
 * Runs one feature operation under a tracker: the work's value, its refusal, its incident (one ID,
 * one record, one report), or a cancellation that reports nothing. The tracker ends exactly once,
 * after the result is settled and outside the work's catch, so a broken tracker can neither turn a
 * success into an incident nor reject this call.
 * @example const run = await runOperation({ deps: { reporter, observability }, operation: 'site.export', scope: 'sites', step: 'Export site', fallback, work });
 */
export async function runOperation<T>(required: RunOperationRequired<T>, optional: DescribeFailureOptions = {}): Promise<OperationRunResult<T>> {
  const { deps, operation, attributes } = required;
  const safe = operationAttributes({ reporter: deps.reporter, attributes }, optional);
  const tracker = startOperation({ observability: deps.observability, name: operation, attributes: safe }, optional);
  const result = await settleWork({ run: required, tracker }, optional);
  const { attributes: settledAttributes, ...verdict } = result.verdict;
  const safeEnd = operationAttributes({ reporter: deps.reporter, attributes: settledAttributes }, optional);
  endOnce({ tracker, verdict: { ...verdict, ...(safeEnd === undefined ? {} : { attributes: safeEnd }) } });
  return result;
}
