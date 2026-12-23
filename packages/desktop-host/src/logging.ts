/**
 * Generalized from OD `apps/packaged/src/logging.ts`. The file-append
 * logger, the console-shim (so `console.log`/`warn`/`error` also land in
 * the log file), and the fatal-`uncaughtException`/`unhandledRejection`
 * handler with a bounded fatal exit are all genuinely
 * generic Electron/Node main-process concerns. Dropped: everything tied to
 * OD's `PackagedNamespacePaths`/`SidecarStamp` (the log path and any
 * startup metadata are now plain caller-supplied strings), and the
 * `OD_DESKTOP_LOG_ECHO` env var name (now a plain boolean option). The
 * "harmless setTypeOfService EINVAL" filter is kept as the *default*
 * predicate (it's a real, still-relevant undici/macOS quirk any Electron
 * app embedding fetch can hit) but is now overridable — a generic host
 * package should not hardcode that a caller's error taxonomy matches OD's.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { describeLogMeta, type LogDiagnosticsSink, type Logger } from '@jini-ai/core/primitives';
import { redactSecrets, type SecretRedactionOptions } from '@jini-ai/core/redaction';

type LogLevel = 'error' | 'info' | 'warn';

// The file line and the console echo carry safe metadata only: `describeLogMeta` projects meta at
// every depth (`error`/`reason` and any Error become class + approved code, opaque objects become
// fixed words, plain error-shaped objects and payload keys become their type, hostile getters/proxies
// become `[unreadable]`), and the error bag is described the
// same way. A caught error's text can quote untrusted input or a credential, and a host's console
// tee cannot protect this file write. Full detail goes only to an injected `diagnostics` sink.
/** The meta and error bag of one call, projected once for both the file line and the echo. */
function projectForLog({ meta, error }: { meta?: Record<string, unknown>; error?: unknown }, _optional: Record<string, never> = {}): Record<string, unknown> | undefined {
  // Never spread the caller's meta: a hostile getter would throw here, before the host sink runs.
  const safeMeta = meta === undefined ? undefined : describeLogMeta({ meta });
  return error === undefined ? safeMeta : { ...safeMeta, error: describeErrorForLog({ err: error }) };
}

// `safeMeta` is already projected (plain JSON values only), so the stringify below cannot throw on
// it; the catch stays for a host that hands a non-string message.
function serializeMessage({ level, message }: { level: LogLevel; message: string }, { safeMeta }: { safeMeta?: Record<string, unknown> } = {}): string {
  const timestamp = new Date().toISOString();
  try {
    return `${JSON.stringify({ level, message, timestamp, ...(safeMeta === undefined ? {} : { meta: safeMeta }) })}\n`;
  } catch (error) {
    // The serializer's own error is described like any other: its text can name meta content.
    // A non-string message may be the very value that failed (e.g. circular), so it is not
    // re-serialized here: this fallback must not throw.
    return `${JSON.stringify({
      level,
      message: typeof message === 'string' ? message : 'Log message could not be serialized',
      timestamp,
      meta: { serializationError: describeErrorForLog({ err: error }) },
    })}\n`;
  }
}

export type LogAppend = (args: { path: string; data: string; encoding: BufferEncoding }) => void;

const appendFile: LogAppend = ({ path, data, encoding }) => appendFileSync(path, data, encoding);

export function appendLogLine({ logPath, line }: { logPath: string; line: string }, { append = appendFile }: { append?: LogAppend } = {}): boolean {
  try {
    append({ path: logPath, data: line, encoding: 'utf8' });
    return true;
  } catch {
    return false;
  }
}

/** Where echoed lines go; defaults to the process's global `console`. */
export type LogConsole = Pick<Console, 'error' | 'info' | 'warn'>;

function createLoggerAppend(logPath: string, out: LogConsole, diagnostics: LogDiagnosticsSink | undefined, append = appendFile): LogAppend {
  try {
    mkdirSync(dirname(logPath), { recursive: true });
  } catch {
    // The append may still succeed (for example, an injected writer). Report the actual write failure.
  }

  let reported = false;
  return args => {
    try {
      append(args);
    } catch (error) {
      // Set the flag before invoking a host callback, which may itself try to log.
      if (reported) return;
      reported = true;
      reportWriteFailure(error, out, diagnostics);
    }
  };
}

function reportWriteFailure(error: unknown, out: LogConsole, diagnostics: LogDiagnosticsSink | undefined): void {
  try {
    const message = 'Log file write failed';
    const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
    const meta = { code: typeof code === 'string' ? code : undefined };
    if (diagnostics) diagnostics({ level: 'error', message, meta, error });
    else out.error(message, meta);
  } catch {
    // Error accessors and host reporting callbacks can throw during a failed write.
  }
}

/**
 * File logger (JSON lines) with an optional console echo. Hosts can supply fileErrorRedaction
 * to add the redacted error message to the file. The console still gets only the safe label.
 * A host that wants the full error injects `diagnostics`: it receives every
 * call unchanged, after the file line; a throwing sink is recorded (class only) and never throws.
 * @complexity O(projected meta, see `describeLogMeta`) per call plus one append.
 */
export function createFileLogger({ logPath }: { logPath: string }, options: { echoToConsole?: boolean; append?: LogAppend; console?: LogConsole; diagnostics?: LogDiagnosticsSink; fileErrorRedaction?: SecretRedactionOptions } = {}): Logger {
  const echo = options.echoToConsole ?? true;
  const out = options.console ?? console;
  const appendOptions = { append: createLoggerAppend(logPath, out, options.diagnostics, options.append) };
  const write = ({ level, message }: { level: LogLevel; message: string }, { meta, error }: { meta?: Record<string, unknown>; error?: unknown } = {}) => {
    // exactOptionalPropertyTypes: absent stays absent, so forward only the fields that were given.
    const given = { ...(meta === undefined ? {} : { meta }), ...(error === undefined ? {} : { error }) };
    const safe = projectForLog(given);
    const fileMeta = fileErrorMeta({ safe, error, redaction: options.fileErrorRedaction });
    appendLogLine({ logPath, line: serializeMessage({ level, message }, fileMeta === undefined ? {} : { safeMeta: fileMeta }) }, appendOptions);
    if (echo) {
      try {
        out[level](message, safe === undefined ? '' : safe);
      } catch {
        // A host console shim can fail independently of the file and diagnostics sinks.
      }
    }
    if (options.diagnostics !== undefined) deliverDiagnostics({ diagnostics: options.diagnostics, level, message, ...given }, { write: line => appendLogLine({ logPath, line }, appendOptions) });
  };
  return {
    error: ({ message }, optional = {}) => write({ level: 'error', message }, optional),
    info: ({ message }, optional = {}) => write({ level: 'info', message }, optional),
    warn: ({ message }, optional = {}) => write({ level: 'warn', message }, optional),
  };
}

/** Project the explicit error separately so opt-in file detail cannot reach the console echo. */
function fileErrorMeta({ safe, error, redaction }: {
  safe: Record<string, unknown> | undefined; error: unknown;
  redaction: SecretRedactionOptions | undefined;
}): Record<string, unknown> | undefined {
  if (error === undefined || redaction === undefined) return safe;
  const label = describeErrorForLog({ err: error });
  const message = redactedFileMessage({ err: error, redaction });
  return { ...safe, error: message ? `${label}: ${message}` : label };
}

/** Read only native error message data. A hostile accessor must never run during a file write.
 * It lives here rather than in core's describer, which every logger and process helper loads. */
function redactedFileMessage({ err, redaction }: { err: unknown; redaction: SecretRedactionOptions }): string {
  try {
    if (!(err instanceof Error)) return '';
    const message: unknown = Object.getOwnPropertyDescriptor(err, 'message')?.value;
    if (typeof message !== 'string') return '';
    // Scrub before truncating so a secret crossing the output limit is still fully recognised.
    return redactSecrets({ input: message }, redaction).slice(0, 1000);
  } catch {
    return '';
  }
}

function deliverDiagnostics(
  { diagnostics, level, message, meta, error }: { diagnostics: LogDiagnosticsSink; level: LogLevel; message: string; meta?: Record<string, unknown>; error?: unknown },
  { write }: { write: (line: string) => void },
): void {
  try {
    diagnostics({ level, message, ...(meta === undefined ? {} : { meta }), ...(error === undefined ? {} : { error }) });
  } catch (sinkError) {
    // The host sink failed: the file line above already recorded the call; record the sink's own
    // failure (class only) so it is not lost, and never throw from a log call.
    write(serializeMessage({ level: 'warn', message: 'diagnostics sink failed' }, { safeMeta: { error: describeErrorForLog({ err: sinkError }) } }));
  }
}

/**
 * Matches the known-harmless undici `setTypeOfService EINVAL` shape (see
 * OD issue #895): certain macOS/VPN configurations refuse to let the
 * kernel set the outbound socket's IP_TOS byte, which has no functional
 * effect on the request. `code` is authoritative when present.
 */
export function isHarmlessSocketOptionError({ value }: { value: unknown }): boolean {
  if (!(value instanceof Error)) return false;
  const message = typeof value.message === 'string' ? value.message : '';
  if (!message || !message.includes('setTypeOfService')) return false;
  const code = (value as NodeJS.ErrnoException).code;
  if (typeof code === 'string' && code.length > 0) return code === 'EINVAL';
  return message.includes('EINVAL');
}

export interface RendererProcessGoneDetails {
  readonly reason: string;
  readonly exitCode: number;
}

export interface InstallFatalExceptionHandlersOptions {
  /** Optional host recovery or reporting callback for renderer exits. */
  onRenderProcessGone?: (details: RendererProcessGoneDetails) => void | Promise<void>;
  isHarmless?: (args: { value: unknown }) => boolean;
  reporter?: Pick<ErrorReporter, 'record'>;
  /** Host-owned native crash or exit hook. Defaults to a nonzero process exit. */
  exit?: (args: { code: number }) => void;
}

type FatalFault = { error: unknown; step: string };
type FatalExceptionHandlerPorts = {
  logger: Logger;
  bindRenderProcessGone?: (listener: (details: RendererProcessGoneDetails) => void) => () => void;
  bindFatalEvents: (listeners: {
    uncaught: (error: unknown) => void;
    rejected: (error: unknown) => void;
  }) => () => void;
};

/**
 * Installs `uncaughtException`/`unhandledRejection` handlers that log and
 * swallow harmless errors, and for anything else remove themselves before
 * calling the host's exit hook. Detaching before reporting keeps a diagnostics fault
 * from reaching the same handlers during teardown. The returned function removes all bindings.
 */
export function installFatalExceptionHandlers(
  { logger, bindFatalEvents, bindRenderProcessGone }: FatalExceptionHandlerPorts,
  { reporter, isHarmless = isHarmlessSocketOptionError, onRenderProcessGone, ...options }: InstallFatalExceptionHandlersOptions = {},
): () => void {
  return installDesktopFatalBoundary({
    bindFatalEvents: listeners => {
      const unbindFatal = bindFatalEvents(listeners);
      // The renderer may be restarted independently of the main process.
      if (!bindRenderProcessGone || !onRenderProcessGone) return unbindFatal;
      try {
        const unbindRenderer = bindRenderProcessGone(details => {
          // A recovery callback may reject without turning the renderer exit into a host failure.
          void orFallback({ work: () => onRenderProcessGone(details), fallback: undefined, step: 'Handle renderer process exit' });
        });
        return () => {
          unbindFatal();
          orFallbackSync({ work: unbindRenderer, fallback: undefined, step: 'Detach renderer exit handler' });
        };
      } catch (error) {
        // Roll back the process listeners if the host cannot subscribe to renderer exits.
        unbindFatal();
        throw error;
      }
    },
    onFatal: fault => {
      const errorId = recordFailureReference({ ...fault, operation: 'process.fatal' }, { reporter });
      logger.error({ message: `The desktop host stopped unexpectedly. Reopen the application. (error ${errorId})` });
    },
  }, {
    ...options,
    handleHarmless: ({ error, step }) => {
      if (!isHarmless({ value: error })) return false;
      orFallbackSync({
        work: () => logger.warn({ message: `swallowed harmless ${step.toLowerCase()}` }, { meta: { label: describeErrorForLog({ err: error }) } }),
        fallback: undefined,
        step: 'Log harmless desktop failure',
      });
      return true;
    },
  }).uninstall;
}

/** Like installFatalExceptionHandlers, with an explicit fatal path for startup failures. */
export function installDesktopFatalBoundary(
  { bindFatalEvents, onFatal }: Pick<FatalExceptionHandlerPorts, 'bindFatalEvents'> & { onFatal: (fault: FatalFault) => void },
  { handleHarmless, exit = ({ code }) => process.exit(code) }: Pick<InstallFatalExceptionHandlersOptions, 'exit'> & {
    handleHarmless?: (fault: FatalFault) => boolean;
  } = {},
): { fatal(fault: FatalFault): void; uninstall(): void } {
  let exiting = false;
  function fatal(fault: FatalFault): void {
    if (exiting) return;
    exiting = true;
    uninstall();
    orFallbackSync({ work: () => onFatal(fault), fallback: undefined, step: 'Log fatal desktop failure' });
    exit({ code: 1 });
  }
  function receive(fault: FatalFault): void {
    const handled = orFallbackSync({ work: () => handleHarmless?.(fault), fallback: false, step: 'Classify fatal desktop failure' });
    if (!handled) fatal(fault);
  }
  const uninstall = bindFatalEvents({
    uncaught: error => receive({ error, step: 'Uncaught exception' }),
    rejected: error => receive({ error, step: 'Unhandled rejection' }),
  });
  return { fatal, uninstall };
}
