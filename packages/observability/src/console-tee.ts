import { format } from "node:util";
import { Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type { ServerLogMetadata } from "@jini-ai/core/contracts/site/platform-server-logs";
import { CUT_MARKER, logMetadataOf, redactLogText, validateLogLimit } from "./log-buffer.js";

/**
 * @file Formats console output once and redacts it before either the terminal or buffer sees it.
 * Generic (no host-product concepts): the capture target is the structural `ConsoleTeeBuffer` port, so a host
 * passes its own log buffer without this module knowing its source vocabulary.
 *
 * Capture must never break logging: a failing redactor emits a safe placeholder, never raw text;
 * a failing or full buffer can only lose the captured copy, never the original console call.
 */

type ConsoleMethod = "debug" | "log" | "info" | "warn" | "error";

/**
 * A capture step that failed and was replaced by a safe fallback. The `error` may quote the text that
 * was being redacted, so a reporter must treat it like the raw output: count it or log its class,
 * never print its message to an unredacted sink.
 */
interface CaptureFailure {
  readonly stage: "redact" | "format" | "correlate" | "append";
  readonly error: unknown;
}

/** Receives each {@link CaptureFailure}; must not throw. Defaults to ignoring them (the output still degrades safely). */
type CaptureFailureReporter = (failure: CaptureFailure) => void;

const ignoreFailure: CaptureFailureReporter = () => undefined;

/**
 * A host-owned record of one child's latest redacted output. Every sink of that child (stdout and stderr)
 * shares the same record, so the tail keeps their real interleaving for a boot-failure message.
 */
export interface RetainedOutputTail {
  outputTail: string;
}

export interface RedactedOutputSinkOptional {
  /** Longest input line kept for redaction; longer lines are dropped whole. */
  readonly maxLineLength?: number;
  /** Longest rendered line, in characters, before the newline. A longer one is cut and says so. */
  readonly maxLength?: number;
  /** Called for each line that lost text to either limit, so that the host can count them. */
  readonly onCut?: () => void;
  readonly onFailure?: CaptureFailureReporter;
  /** Receives each emitted (already redacted and bounded) line before the parent sink does. */
  readonly retain?: RetainedOutputTail;
  /** Formats an already redacted, bounded line (including its newline) for the retained tail.
   * If it throws, `onFailure` hears the error and the tail keeps the redacted line. */
  readonly formatTailLine?: (required: { line: string }) => string;
  /** Characters of tail kept after a trim; defaults to 16 KiB.
   * Use a nonnegative integer. Zero disables retention. */
  readonly tailKeepChars?: number;
}

const DEFAULT_TAIL_KEEP_CHARS = 16_384;

function formatRetainedLine(
  line: string,
  formatTailLine: RedactedOutputSinkOptional["formatTailLine"],
  onFailure: CaptureFailureReporter,
): string {
  try {
    return formatTailLine?.({ line }) ?? line;
  } catch (error) {
    onFailure({ stage: "format", error });
    return line;
  }
}

function retainTail(
  { retain, line }: { retain: RetainedOutputTail; line: string },
  { tailKeepChars = DEFAULT_TAIL_KEEP_CHARS }: { tailKeepChars?: number } = {},
): void {
  retain.outputTail += line;
  // Amortize tail copies across small log lines: trim only once the tail doubles, then keep the latest window.
  if (retain.outputTail.length > 2 * tailKeepChars) retain.outputTail = retain.outputTail.slice(-tailKeepChars);
}

/**
 * Frames child output before invoking the caller's existing redactor, including an unterminated
 * final line. Never closes the parent sink. Oversized lines are discarded whole so cutting a
 * credential before redaction cannot expose a fragment. Redactor failures emit fixed copy.
 * @param required Parent sink and redaction policy; no process globals are read.
 * @param optional Input-line and rendered-line limits, in characters; `onFailure` hears each redactor failure;
 *   `retain` receives every emitted line (shared by all of one child's sinks), trimmed per `tailKeepChars`.
 * @returns A writable for one child stream; ending it, or its source unpiping at EOF, flushes the last line.
 * @complexity O(n) time for n input characters; O(maxLineLength) retained space.
 * @example child.stderr.pipe(createRedactedOutputSink({ sink: process.stderr, redact }));
 */
export function createRedactedOutputSink(
  { sink, redact }: { sink: Pick<Writable, "write">; redact: (required: { text: string }) => string },
  {
    maxLineLength = 65_536, maxLength = 2_000, onFailure = ignoreFailure, onCut, retain,
    tailKeepChars = DEFAULT_TAIL_KEEP_CHARS, formatTailLine,
  }: RedactedOutputSinkOptional = {},
): Writable {
  // Fractional windows can become slice(-0), which retains the entire string.
  if (retain) validateLogLimit("tailKeepChars", tailKeepChars, 0);
  // Clear stale output even if this child emits no lines.
  if (retain && tailKeepChars === 0) retain.outputTail = "";
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let oversized = false;
  const emit = () => {
    let safe = "[output redaction failed]";
    try { safe = oversized ? "[oversized output line omitted]" : redact({ text: pending }); }
    catch (error) { onFailure({ stage: "redact", error }); } // Raw child bytes must never be the fallback.
    if (safe) {
      const long = safe.length > maxLength;
      if (long || oversized) onCut?.();
      const shown = long ? `${safe.slice(0, Math.max(0, maxLength - CUT_MARKER.length))}${CUT_MARKER}`.slice(0, maxLength) : safe;
      const line = `${shown}\n`;
      if (retain && tailKeepChars !== 0) {
        retainTail({ retain, line: formatRetainedLine(line, formatTailLine, onFailure) }, { tailKeepChars });
      }
      sink.write(line);
    }
    pending = "";
    oversized = false;
  };
  const append = ({ text }: { text: string }, _optional = {}) => {
    let start = 0;
    while (start < text.length) {
      const newline = text.indexOf("\n", start);
      const end = newline === -1 ? text.length : newline;
      if (!oversized && pending.length + end - start > maxLineLength) { pending = ""; oversized = true; }
      if (!oversized) pending += text.slice(start, end);
      if (newline === -1) return;
      emit();
      start = newline + 1;
    }
  };
  const flush = () => { append({ text: decoder.end() }); if (pending || oversized) emit(); };
  const writable = new Writable({
    write(chunk: Buffer, _encoding, done) { append({ text: decoder.write(chunk) }); done(); },
    final(done) { flush(); done(); },
  });
  // A source piped with { end: false } (Jini's daemon adapter keeps host sinks open across respawns)
  // never calls end(); its EOF only unpipes, and the unterminated last line is often the native crash.
  writable.on("unpipe", flush);
  return writable;
}

/** Severity of a captured line; `log` and `info` both map to `info`. */
export type ConsoleTeeLevel = "debug" | "info" | "warn" | "error";

/**
 * The capture target. `append` is declared as a method so a host buffer whose `source` is a narrower
 * union than `string` is still assignable (method parameters are compared bivariantly).
 */
export interface ConsoleTeeBuffer {
  append(input: ConsoleTeeLine): unknown;
}

export interface ConsoleTeeLine extends ServerLogMetadata {
  readonly level: ConsoleTeeLevel;
  readonly source: string;
  readonly message: string;
}

const LEVEL_BY_METHOD: Record<ConsoleMethod, ConsoleTeeLevel> = {
  debug: "debug", log: "info", info: "info", warn: "warn", error: "error",
};

/** The slice of `console` the tee replaces; injectable so tests never patch the real console. */
export type TeeableConsole = Record<ConsoleMethod, (...args: unknown[]) => void>;

export interface InstallConsoleTeeRequired {
  readonly buffer: ConsoleTeeBuffer;
}

export interface InstallConsoleTeeOptional {
  /** Defaults to the global `console`. */
  readonly target?: TeeableConsole;
  /** Tag stored with each line; defaults to `"server"`. */
  readonly source?: string;
  /** Applied before both copies; by default secrets and contact details are masked, as in every log.
   * Redactor failure never exposes raw text. */
  readonly redact?: (required: { text: string }, optional?: Record<string, never>) => string;
  /** The ids of whatever is running when a line is logged, asked once per line, so that the log can
   * be narrowed to one error, run or trace.
   * Also accepts span, release and environment metadata. */
  readonly correlate?: () => ServerLogMetadata;
  /** Renders what the terminal receives, for example one JSON line. Gets only the already redacted
   * line and ids, so masking cannot break the structure it builds. Anything it adds of its own is the
   * app's to mask. The buffer keeps the unformatted message. */
  readonly formatLine?: (required: ConsoleTeeLine, optional?: Record<string, never>) => string;
  /** Hears each formatting, redaction or buffer failure; the console call is never interrupted by it. */
  readonly onFailure?: CaptureFailureReporter;
}

/** A line without its ids is still worth keeping, so a failure here drops only them. */
function correlated(
  { correlate, redact }: { readonly correlate: InstallConsoleTeeOptional["correlate"] | undefined } & Required<Pick<InstallConsoleTeeOptional, "redact">>,
  { onFailure = ignoreFailure }: { onFailure?: CaptureFailureReporter } = {},
): ServerLogMetadata {
  if (!correlate) return {};
  try {
    return logMetadataOf(correlate(), text => {
      try {
        return redact({ text });
      } catch (error) {
        // One unavailable field must not discard the other masked identifiers.
        onFailure({ stage: "correlate", error });
        return undefined;
      }
    });
  } catch (error) {
    onFailure({ stage: "correlate", error });
    return {};
  }
}

function terminalText(
  { line, formatLine }: { line: ConsoleTeeLine; formatLine: InstallConsoleTeeOptional["formatLine"] },
  { onFailure = ignoreFailure }: { onFailure?: CaptureFailureReporter } = {},
): string {
  if (!formatLine) return line.message;
  try {
    return formatLine(line);
  } catch (error) {
    onFailure({ stage: "format", error });
    return line.message;
  }
}

function safeAppend(
  { buffer, line }: { buffer: ConsoleTeeBuffer; line: ConsoleTeeLine },
  { onFailure = ignoreFailure }: { onFailure?: CaptureFailureReporter } = {},
): void {
  try {
    buffer.append(line);
  } catch (error) {
    // Losing one captured line is acceptable; throwing out of console.error is not.
    onFailure({ stage: "append", error });
  }
}

/**
 * Wraps console.debug/log/info/warn/error so each call is also appended to the buffer.
 * The original method receives the formatted, redacted string before the buffer copy is appended.
 * @param required The buffer to append to.
 * @param optional Console to patch (tests), source tag and injected redactor.
 * @returns Uninstall, restoring exactly the methods this call replaced.
 * @complexity O(n) formatting space/time for n output characters, plus the injected redactor and buffer.
 * @example const uninstall = installConsoleTee({ buffer });
 */
export function installConsoleTee(required: InstallConsoleTeeRequired, optional: InstallConsoleTeeOptional = {}): () => void {
  const target = optional.target ?? (console as unknown as TeeableConsole);
  const source = optional.source ?? "server";
  const redact = optional.redact ?? (({ text }) => redactLogText(text));
  const onFailure = optional.onFailure ?? ignoreFailure;
  const originals = new Map<ConsoleMethod, (...args: unknown[]) => void>();
  for (const method of Object.keys(LEVEL_BY_METHOD) as ConsoleMethod[]) {
    const original = target[method];
    originals.set(method, original);
    target[method] = (...args: unknown[]) => {
      let message = "[log redaction failed]";
      try {
        message = redact({ text: format(...args) });
      } catch (error) {
        // Formatting or redaction failure must never send the raw arguments to a log shipper.
        onFailure({ stage: "format", error });
      }
      const metadata = correlated({ correlate: optional.correlate, redact }, { onFailure });
      const line = { level: LEVEL_BY_METHOD[method], source, message, ...metadata };
      original.call(target, terminalText({ line, formatLine: optional.formatLine }, { onFailure }));
      safeAppend({ buffer: required.buffer, line }, { onFailure });
    };
  }
  return () => {
    for (const [method, original] of originals) target[method] = original;
  };
}
