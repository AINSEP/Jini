import { redactSecrets } from './redact.js';
import { keepTextEnd, keepTextStart } from './redaction-cut.js';
import { stripControlSequences } from './text/sanitize-untrusted-text.js';

/** Portable evidence for one failure. No stack, request, headers or arbitrary cause. */
export type FailureRecord = {
  readonly code: string;
  readonly status?: number;
  readonly vendorMessage?: string;
  readonly stderrTail?: string;
  readonly exitCode?: number;
  readonly signal?: string;
  readonly runId?: string;
  readonly nativeEventType?: string;
  readonly nativeThreadId?: string;
  readonly nativeEventText?: string;
};

type Options = {
  code?: string | undefined;
  runId?: string | undefined;
  exactSecrets?: readonly (string | null | undefined)[] | undefined;
  redactCards?: boolean | undefined;
};
const LIMIT = 2048;
const BODY_BYTES = 16 * 1024;

function clean(value: unknown, options: Options, redactCards = options.redactCards === true): string {
  if (typeof value !== 'string') return '';
  const input = stripControlSequences({ text: value }).trim();
  return redactSecrets({ input }, {
    exactSecrets: options.exactSecrets ?? [], redactPii: false, redactCards,
    extraPatterns: [
      { name: 'daemon_token', regex: /JINI_DAEMON_TOKEN\s*=\s*\S+/gi },
      { name: 'credential', regex: /\bcredential\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|\S+)/gi },
    ],
  });
}

function field(value: unknown, key: string): unknown {
  if (value === null || typeof value !== 'object') return undefined;
  try { return Reflect.get(value, key); } catch { return undefined; }
}

function label(value: unknown): string {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' ? value.trim() : '';
}

function processFields(source: unknown, options: Options): Partial<FailureRecord> {
  const exitCode = field(source, 'exitCode');
  const signal = clean(field(source, 'signal'), options).slice(0, 64);
  const stderrTail = keepTextEnd({ text: clean(field(source, 'stderrTail') ?? field(source, 'stderr'), options), max: LIMIT });
  return {
    ...(typeof exitCode === 'number' && Number.isSafeInteger(exitCode) ? { exitCode } : {}),
    ...(signal && { signal }), ...(stderrTail && { stderrTail }),
  };
}

function messageOf(source: unknown): unknown {
  return field(source, 'vendorMessage') ?? field(source, 'message') ?? source;
}

function nativeFacts(source: unknown, options: Options): Partial<FailureRecord> {
  const type = clean(field(source, 'nativeEventType'), options);
  const thread = clean(field(source, 'nativeThreadId'), options, false);
  const text = keepTextStart({ text: clean(field(source, 'nativeEventText'), options), max: 512 });
  return {
    ...(/^[a-z][a-z0-9_.-]{0,63}$/.test(type) && { nativeEventType: type }),
    ...(/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(thread) && { nativeThreadId: thread }),
    ...(text && { nativeEventText: text }),
  };
}

function record(source: unknown, options: Options): FailureRecord {
  const code = label(field(source, 'code')) || options.code || 'UNKNOWN_ERROR';
  const status = field(source, 'status') ?? field(source, 'statusCode');
  const runId = clean(options.runId ?? field(source, 'runId'), options, false).slice(0, 256);
  const message = messageOf(source);
  const vendorMessage = keepTextStart({ text: clean(message, options), max: LIMIT });
  return {
    code: clean(code, options).slice(0, 128) || 'UNKNOWN_ERROR',
    ...(typeof status === 'number' && Number.isSafeInteger(status) ? { status } : {}),
    ...(vendorMessage && { vendorMessage }), ...(runId && { runId }), ...processFields(source, options), ...nativeFacts(source, options),
  };
}

/** Preserve typed errors and revalidate an attached record at each trust boundary. */
export function fromThrown({ error }: { error: unknown }, options: Options = {}): FailureRecord {
  const attached = field(error, 'failure');
  if (!label(field(attached, 'code'))) return record(error, options);
  const failure = record(attached, options);
  // A partial record may only supply transport facts. Keep the typed wrapper's code and
  // use its text if the vendor did not provide a more specific message.
  const outer = record(error, { ...options, code: failure.code });
  return { ...outer, ...failure, code: outer.code };
}

/** A missing exit code and signal remain absent. Zero is a real exit code. */
export function fromChildExit(input: {
  exitCode?: number | null; signal?: string | null; stderrTail?: string; vendorMessage?: string;
}, options: Options = {}): FailureRecord {
  const code = input.signal ? `AGENT_SIGNAL_${input.signal}` : exitLabel(input.exitCode);
  return record(input, { ...options, code: options.code || code });
}

const SIGNAL_WORDS: ReadonlyMap<string, string> = new Map([
  ['SIGKILL', 'was force-killed'],
  ['SIGTERM', 'was asked to stop'],
  ['SIGINT', 'was interrupted'],
  ['SIGHUP', 'was sent a hangup'],
  ['SIGABRT', 'aborted'],
  ['SIGSEGV', 'crashed on an invalid memory access'],
  ['SIGBUS', 'crashed on an invalid memory access'],
  ['SIGILL', 'crashed on an invalid instruction'],
  ['SIGFPE', 'crashed on an arithmetic error'],
]);

/** A child's exit in plain words, to follow the process's name ("The worker was force-killed
 * (SIGKILL)"). It says what was observed, never why: SIGKILL can mean out of memory but does not
 * prove it. */
export function describeChildExit(input: { exitCode?: number | null; signal?: string | null }): string {
  if (input.signal) return describeSignal(input.signal);
  if (input.exitCode == null) return 'ended without reporting an exit code or signal';
  return input.exitCode === 0 ? 'exited normally (exit code 0)' : `exited with an error (exit code ${input.exitCode})`;
}

function describeSignal(signal: string): string {
  // Only a signal's own spelling is echoed; anything else is not safe to show as one.
  if (!/^SIG[A-Z0-9]{1,12}$/.test(signal)) return 'was stopped by an unrecognised signal';
  return `${SIGNAL_WORDS.get(signal) ?? 'was stopped by a signal'} (${signal})`;
}

function exitLabel(exitCode: number | null | undefined): string {
  return exitCode == null || exitCode === 0 ? 'AGENT_TERMINATED_UNKNOWN' : `AGENT_EXIT_${exitCode}`;
}

// Stop at the diagnostic budget even when a server never closes its response.
async function readBody(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let remaining = BODY_BYTES;
  let text = '';
  try {
    while (remaining > 0) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      text += decoder.decode(chunk.value.subarray(0, remaining), { stream: true });
      remaining -= chunk.value.length;
    }
    void reader.cancel().catch(() => undefined);
    return text;
  } finally {
    reader.releaseLock();
  }
}

// Select error fields only. Never serialize an unknown JSON object or its request metadata.
function vendorFields(text: string): { code?: string; message?: unknown } {
  let body: unknown;
  try { body = JSON.parse(text); }
  catch { return /^\s*(?:\{|\[)/.test(text) ? {} : { message: text }; }
  if (typeof body === 'string') return { message: body };
  const error = field(body, 'error');
  const code = label(field(error, 'code')) || label(field(body, 'code'));
  const message = field(body, 'error_description') ?? field(error, 'message') ?? field(body, 'message')
    ?? field(body, 'detail') ?? error;
  return { code, message };
}

/** Consume a failed Fetch response once. Unreadable bodies still yield a status and code. */
export async function fromHttpResponse({ response }: { response: Response }, options: Options = {}): Promise<FailureRecord> {
  const text = await readBody(response).catch(() => '');
  const { status } = response;
  return record({ status, ...vendorFields(text) }, { ...options, code: options.code || `HTTP_${status}` });
}

/** Plain text suitable for a status notice or issue report. The server's or vendor's own sentence
 * leads, because notices headline the first line; with no sentence the code line leads. */
export function failureReason({ failure }: { failure: FailureRecord }): string {
  const { code, status, vendorMessage, stderrTail, signal, exitCode, runId } = failure;
  const fields = [code, status && `HTTP ${status}`, exitCode !== undefined && `exit ${exitCode}`, signal, runId && `run ${runId}`];
  return [vendorMessage, fields.filter(Boolean).join(' · '), stderrTail].filter(Boolean).join('\n');
}

/** Retain the operation label for existing consumers of Error.message. */
export function failureError({ failure, message }: { failure: FailureRecord; message: string }): Error & { failure: FailureRecord; code: string } {
  const prefix = keepTextStart({ text: clean(message, {}), max: LIMIT });
  const detail = [failure.vendorMessage, failure.stderrTail].filter(Boolean).join('\n');
  return Object.assign(new Error(detail ? `${prefix}: ${detail}` : prefix), { failure, code: failure.code });
}
