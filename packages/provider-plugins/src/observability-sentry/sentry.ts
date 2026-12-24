/**
 * @file The Sentry adapter for diagnostics' `ObservabilityPort`, shipped as the
 * `observability-sentry` provider plugin — the only module in this distribution's Sentry artifact
 * that imports `@sentry/*` (bundled; no runtime peer). Moved out of the first host application's
 * core (its `platform/observability/sentry.ts`) and then out of `@jini-ai/diagnostics`
 * (its former `./observability/sentry` subpath) on 2026-10-25 by owner decision, the same as the
 * OpenTelemetry plugin, and selected the same way (see its header): a host loads this plugin only
 * when it is installed, enabled and configured with a DSN, so an install without Sentry never loads
 * the SDK (measured 2026-10-25: ~465 ms, +40 MB RSS when loaded).
 *
 * Sentry is an error tracker, not a tracing backend: this adapter maps the two feature-level signals
 * (`trackOperation` → a Sentry span, a transaction when it is a root; `reportError` →
 * `captureException`) and leaves request/DB/outbound/agent-run signals to the OpenTelemetry adapter
 * (no-op here). When both are configured, the host fans out to both (diagnostics' fan-out).
 *
 * NO PROMPT, REPLY OR COST IS SENT. An error goes as its type, its code, its message and its source
 * file positions, message and stack masked by core's `redactThrownText`: keys, emails, phone numbers
 * and home folders are hidden, but input a library quotes inside its own error message is still sent.
 * Names and attributes pass `../export-attributes.ts`, so provider, model and tool names go only when
 * the host allows them in `aiFields`. The computer's name is not sent. A native crash dump holds
 * process memory, so its upload is offered only with `nativeCrashUpload: true`.
 *
 * PROCESS-WIDE STATE IS THE HOST'S, never this adapter's (review 2026-10-25 #5):
 * - Never `Sentry.init()`: init installs a process-wide client and default integrations (global
 *   handlers, auto-instrumentation) — the same "never take over process-wide registration" rule
 *   the OpenTelemetry plugin follows for the tracer provider.
 * - Never `NodeClient#init()` either: in @sentry/node 11.6.0 it selects Sentry's AsyncLocalStorage
 *   (or OTel) async-context strategy for the WHOLE process, which would replace a strategy a host
 *   that already uses Sentry chose. Without it the client still sends (measured: transactions and
 *   exception events reach the transport); scopes fall back to whatever strategy the host set, and
 *   this adapter carries its own parent span in its own AsyncLocalStorage.
 * - `enableRuntimeChannelInjection: false`: the NodeClient constructor otherwise registers
 *   diagnostics-channel hooks for auto-instrumentation, process-wide.
 * - A host that already initialized Sentry passes its own client (`options.client`): it is reused,
 *   never re-configured, and `dispose` leaves it open (the host owns it).
 *
 * Independent operations start a FRESH trace (review #4): a root operation runs inside
 * `startNewTrace`, so two unrelated tool calls never share the ambient scope's trace id; a nested
 * operation is parented explicitly on its enclosing operation's span.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { NodeClient, captureEvent, captureException, defaultStackParser, makeNodeTransport, startInactiveSpan, startNewTrace, withActiveSpan, withScope, type NodeOptions, type Span } from "@sentry/node";
import type { SentryProviderContext } from "./contract.js";
import {
  createNoopObservabilityPort,
  type ErrorReport,
  type ObservabilityAdapter,
} from "@jini-ai/core/contracts/observability";
import { createProviderTelemetryReporter, type ProviderTelemetryOptions } from "../telemetry-reporter.js";
import { redactThrownText, thrownCauses, type RedactedThrownText } from '@jini-ai/core/redaction';
import { trimCharsEnd } from '@jini-ai/core/text';
import { reportedErrorType } from '@jini-ai/core/errors/group';
import { exportAttributes, exportId, exportName, exportOperationName, type AllowedAiFields } from '../export-attributes.js';

export interface SentryConfigEnabled {
  enabled: true; dsn: string; environment?: string; tracesSampleRate: number;
  release?: string;
  /** Set on the scope of every signal (exceptions and transactions): the host's site attribution. */
  tags?: Readonly<Record<string, string>>;
}

/** The client slice this adapter uses; a host's own `NodeClient` satisfies it. */
type SentryClient = Pick<NodeClient, "close" | "getOptions">;

export interface SentryAdapterOptions extends ProviderTelemetryOptions {
  /** Host policy, separate from configuration and consent. Missing permission denies export. */
  exportEnabled?: boolean;
  /** Which AI details may be sent. Absent sends no provider, model or tool name. */
  aiFields?: AllowedAiFields;
  /** Offers `port.crashUpload`, the address a desktop app uploads native crash dumps to. Off unless
   * `true`, and it still needs `exportEnabled`. A dump holds process memory, so it can contain text a
   * person typed. */
  nativeCrashUpload?: boolean;
  /** Test seam: a transport that records envelopes instead of sending them. */
  transport?: NodeOptions["transport"];
  /** A client the host already initialized: reused as-is, never closed by `dispose`. */
  client?: SentryClient;
}

// Sentry span status codes: 1 ok, 2 error (`@sentry/core` SPAN_STATUS_*).
const SPAN_STATUS_OK = 1;
const SPAN_STATUS_ERROR = 2;

type SentryFrame = ReturnType<typeof defaultStackParser>[number];

function sourceFilename(filename: string): string | undefined {
  const path = sourcePath(filename);
  const source = path?.split('/').at(-1);
  return source && /^[a-z0-9_$.-]{1,128}\.[a-z0-9]{1,12}$/i.test(source) ? source : undefined;
}

function sourcePath(filename: string): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(filename)) {
    try { return new URL(filename).pathname; } catch { return undefined; }
  }
  return filename.split(/[?#]/, 1)[0]?.replaceAll('\\', '/');
}

/** Source basenames and positions are enough to group errors without exporting local paths or symbols. */
function sanitizedFrames(stack: string | undefined): SentryFrame[] {
  if (!stack) return [];
  const frames = defaultStackParser(stack).slice(-30);
  return frames.flatMap(({ filename, lineno, colno }) => {
    const source = filename === undefined ? undefined : sourceFilename(filename);
    if (source === undefined) return [];
    return [{ filename: source, ...(typeof lineno === 'number' && Number.isSafeInteger(lineno) ? { lineno } : {}), ...(typeof colno === 'number' && Number.isSafeInteger(colno) ? { colno } : {}) }];
  });
}

/** A code names the failure without repeating what a person typed. */
function errorCode({ error, context }: ErrorReport): string {
  return exportName((error as { code?: unknown } | null | undefined)?.code, context) ?? '';
}

/** The thrown value's own message and stack. Its causes are kept apart: their frames would read as
 * its own. */
function maskedText({ error, context }: ErrorReport): RedactedThrownText {
  return redactThrownText({ error }, { exactSecrets: context.exactSecrets, causes: false });
}

/** What the failure was caused by, masked, as a context field. */
function causeContext({ error, context }: ErrorReport): { causes?: { chain: string } } {
  const { message } = redactThrownText({ error: thrownCauses({ error }) }, { exactSecrets: context.exactSecrets });
  return message === null ? {} : { causes: { chain: message } };
}

/** A copy of the thrown value holding its type, masked message and frames; causes and custom fields
 * stay here. */
function sanitizedException(report: ErrorReport, helpers: SentryProviderContext): { sanitized: Error; frames: SentryFrame[]; message: string | null } {
  const { error, context } = report;
  const reported = reportedErrorType({ error }, { label: context.label, exactSecrets: context.exactSecrets });
  // `Error` says nothing; an approved code or a class the host registered says more.
  const type = reported === 'Error' ? helpers.describeReportedError({ error }).type : reported;
  const { message, stack } = maskedText(report);
  const frames = sanitizedFrames(stack ?? undefined);
  const sanitized = new Error(message ?? '');
  sanitized.name = exportName(type, context) ?? 'Error';
  const lines = [...frames].reverse().map(frame => `    at ${frame.filename}:${frame.lineno ?? 1}:${frame.colno ?? 1}`);
  // The SDK parses this again. Keeping the message out of the stack header prevents a multiline message from adding frames.
  sanitized.stack = ['Error', ...lines].join('\n');
  return { sanitized, frames, message };
}

interface Allowed { readonly helpers: SentryProviderContext; readonly aiFields: AllowedAiFields | undefined }

/** The code and incident id are tags, so that either can be searched for. */
function reportTags({ context, code, incidentId }: { context: ErrorReport['context']; code: string; incidentId: string | undefined }): Record<string, string> {
  return {
    operation: exportOperationName(context.operation, context) ?? 'unknown',
    ...(code === '' ? {} : { 'error.code': code }),
    ...(incidentId === undefined ? {} : { 'incident.id': incidentId }),
  };
}

function captureReport(report: ErrorReport, { helpers, aiFields }: Allowed): void {
  const { context } = report;
  const { exactSecrets } = context;
  const { sanitized, frames, message } = sanitizedException(report, helpers);
  // A provider may be loaded by a host whose attribute helper only knows standing redaction rules.
  const attributes = exportAttributes(context.attributes ?? {}, { aiFields, exactSecrets });
  const code = errorCode(report);
  const incidentId = exportId(context.incidentId, context);
  const details = { ...(context.level ? { level: context.level } : {}), tags: reportTags({ context, code, incidentId }), contexts: {
    operation: helpers.redactOperationAttributes({ attributes }),
    ...causeContext(report),
    ...(context.trace ? { otel: { trace_id: context.trace.traceId, span_id: context.trace.spanId } } : {}),
  } };
  if (incidentId === undefined) {
    // A value with no message of its own is named by its code.
    if (message === null) sanitized.message = code;
    captureException(sanitized, details);
    return;
  }
  captureEvent({ ...details, exception: { values: [{
    // A report with no label gets no type here: the message and the incident id name it.
    ...(context.label === undefined ? {} : { type: sanitized.name }), value: message ?? incidentId,
    ...(frames.length === 0 ? {} : { stacktrace: { frames } }),
  }] } });
}

/** Build a private SDK client; enabled gates its outbound transport without changing local admission. */
function privateClient({ config, transport, exportEnabled }: { config: SentryConfigEnabled; transport: NonNullable<NodeOptions["transport"]>; exportEnabled: boolean }): NodeClient {
  return new NodeClient({
    enabled: exportEnabled === true,
    dsn: config.dsn, environment: config.environment, tracesSampleRate: config.tracesSampleRate,
    ...(config.release === undefined ? {} : { release: config.release }),
    // The SDK would otherwise send the computer's name, which often holds a person's name.
    includeServerName: false,
    // No default integrations: they patch globals. Collect nothing personal (Sentry 11's successor to
    // sendDefaultPii): no user/IP, cookies, headers, query strings, bodies or local variable values.
    integrations: [], stackParser: defaultStackParser, transport,
    enableRuntimeChannelInjection: false,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, urlQueryParams: false, httpBodies: [], stackFrameVariables: false },
  });
}

/** Derive the native endpoint without exposing a DSN's optional secret key. Invalid DSN: absent.
 * @complexity O(n) in DSN length; configuration only, with no network or global registration. */
function minidumpEndpoint({ dsn }: { dsn: string }, _options = {}): string | undefined {
  try {
    const url = new URL(dsn);
    const parts = trimCharsEnd({ text: url.pathname, chars: '/' }).split('/');
    const project = parts.pop();
    if (!/^https?:$/.test(url.protocol) || !url.username || !/^\d+$/.test(project ?? '')) return undefined;
    return `${url.protocol}//${url.host}${parts.join('/')}/api/${project}/minidump/?sentry_key=${encodeURIComponent(decodeURIComponent(url.username))}`;
  } catch { return undefined; }
}

/** The port's `crashUpload` member, only for a host that asked for it and may export. */
function nativeUpload({ dsn }: { dsn: string }, { nativeCrashUpload, exportEnabled }: SentryAdapterOptions): Pick<ObservabilityAdapter['port'], 'crashUpload'> {
  const submitURL = nativeCrashUpload === true && exportEnabled === true ? minidumpEndpoint({ dsn }) : undefined;
  if (submitURL === undefined) return {};
  return { crashUpload({ release, environment }: { release: string; environment: string }, _options = {}) {
    return { submitURL, globalExtra: { sentry: JSON.stringify({ release, environment }) } };
  } };
}

/**
 * @param required The configuration and diagnostics' helpers as the host binds them (`context`); never imported here.
 * @param options Host export permission, SDK seams and local diagnostics. Missing permission denies.
 * @returns `{ port, dispose }`: allowed operations/errors reach Sentry; denied errors still admit
 *   locally, and native upload configuration is withheld;
 *   `dispose` flushes and closes a private client, removes its constructor's flush listeners and
 *   never throws; private clients are never initialized globally.
 * @throws SDK construction errors (an invalid DSN) during setup.
 * @complexity O(1) per signal, excluding the SDK's own buffered send.
 */
export function createSentryObservabilityAdapter({ config, context: helpers }: { config: SentryConfigEnabled; context: SentryProviderContext }, options: SentryAdapterOptions = {}): ObservabilityAdapter {
  const exportEnabled = options.exportEnabled === true;
  const owned = options.client === undefined;
  const reporter = createProviderTelemetryReporter({ endpoint: config.dsn, describeTelemetryFailure: helpers.describeTelemetryFailure }, options);
  const transport: NonNullable<NodeOptions["transport"]> = createSentryTransport(options, reporter);
  const client = (options.client ?? privateClient({ config, transport, exportEnabled })) as NodeClient;
  const active = new AsyncLocalStorage<Span>();
  // A span keeps the scope it started in, so tags set here reach its transaction as well as exceptions.
  const inClient = <T>(fn: () => T): T => withScope((scope) => { scope.setClient(client); scope.setTags(config.tags ?? {}); return fn(); });
  const port: ObservabilityAdapter["port"] = {
    // Numeric metrics have no matching configured Sentry pipeline; inherit the port's no-op.
    ...createNoopObservabilityPort({}),
    ...nativeUpload(config, options),
    trackOperation: createSentryOperationTracker({ exportEnabled, active, helpers, aiFields: options.aiFields, inClient }),
    reportError(report) {
      // Denied export is still an admitted local handoff, preserving request deduplication.
      if (!exportEnabled && !owned) return undefined;
      try {
        const span = active.getStore();
        const capture = (): void => captureReport(report, { helpers, aiFields: options.aiFields });
        inClient(() => (span ? withActiveSpan(span, capture) : capture()));
        return undefined;
      } catch {
        // Best-effort, as in every adapter: a broken SDK must not turn a handled failure into a crash.
        return false;
      }
    },
  };
  reporter.initialized({ message: exportEnabled ? "Sentry reporting" : "Sentry export disabled" });
  return {
    port,
    dispose: async () => {
      if (!owned) return;
      try { await client.close(2_000); } catch { /* best-effort */ }
    },
  };
}

function createSentryOperationTracker({ exportEnabled, active, helpers, aiFields, inClient }: Allowed & { exportEnabled: boolean; active: AsyncLocalStorage<Span>; inClient: <T>(fn: () => T) => T }): ObservabilityAdapter['port']['trackOperation'] {
  const safeAttributes = (attributes: Readonly<Record<string, unknown>>) => helpers.redactOperationAttributes({ attributes: exportAttributes(attributes, { aiFields }) });
  return ({ name, attributes = {} }) => {
    // A host-owned enabled client must never receive denied spans. Work still runs locally.
    if (!exportEnabled) return createNoopObservabilityPort({}).trackOperation({ name, attributes });
    const parentSpan = active.getStore();
    const safe = safeAttributes(attributes);
    const spanName = exportOperationName(name) ?? 'operation';
    const span = inClient(() => (parentSpan
      ? startInactiveSpan({ name: spanName, op: spanName, attributes: safe, parentSpan })
      : startNewTrace(() => startInactiveSpan({ name: spanName, op: spanName, attributes: safe, forceTransaction: true }))));
    let ended = false;
    return {
      run: (fn) => active.run(span, fn),
      traceIds: () => { const { traceId, spanId } = span.spanContext(); return { traceId, spanId }; },
      end({ outcome, failed, attributes: settled = {} }) {
        if (ended) return;
        ended = true;
        span.setAttributes(safeAttributes({ ...settled, "operation.outcome": outcome }));
        span.setStatus(failed ? { code: SPAN_STATUS_ERROR, message: exportName(outcome) ?? 'error' } : { code: SPAN_STATUS_OK });
        span.end();
      },
    };
  };
}

function createSentryTransport(options: SentryAdapterOptions, reporter: ReturnType<typeof createProviderTelemetryReporter>): NonNullable<NodeOptions['transport']> {
  return (input) => {
    const inner = (options.transport ?? makeNodeTransport)(input);
    return { ...inner, async send(envelope) {
      if (options.signal?.aborted) return { statusCode: 200 };
      try {
        const result = await inner.send(envelope);
        const statusCode = result.statusCode;
        const ok = statusCode !== undefined && statusCode >= 200 && statusCode < 300;
        reporter.result({ phase: "export", outcome: ok ? "ok" : "failed", error: { statusCode } });
        return result;
      } catch (error) {
        reporter.result({ phase: "export", outcome: "failed", error });
        throw error;
      }
    } };
  };
}
