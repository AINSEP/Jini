import { logExpiry } from "./log-age.js";
import { createWriteRetry, dropTornTail } from "./log-retry.js";
import { Buffer } from "node:buffer";
import {
  appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, readdirSync, renameSync, unlinkSync,
} from "node:fs";
import { appendFile, mkdir, open } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import type { ServerLogMetadata } from "@jini-ai/core/contracts/site/platform-server-logs";
import { createPrivateKeyLineRedactor, redactValue } from "@jini-ai/core/redaction";
import type { IngressReceipt } from "./renderer-fault.js";
import { installConsoleTee, type InstallConsoleTeeOptional } from "./console-tee.js";
import {
  createLogBufferCapture, cutToFit, encodeLogEntry, fitLogEntry, logMetadataOf, redactLogInput, redactLogText, validateLogLimit,
  type EncodedLogEntry, type FittedLogRecord, type LogBuffer, type LogBufferOptions, type LogEntry, type LogRedactor,
} from "./log-buffer.js";

export {
  createLogBuffer, type DecodedLogLine, type LogBuffer, type LogBufferOptions, type LogDecoder, type LogEntry, type LogInput,
  type LogRedactor, type SubscribableLogBuffer,
} from "./log-buffer.js";
export { createSqliteLogStore } from './sqlite-logs.js';
export { readStructuredLogRecord } from "./structured-log-record.js";

const DEFAULT_MAX_BYTES = 5_000_000;
const DEFAULT_KEEP_FILES = 3;
const READ_CHUNK_BYTES = 64 * 1024;
const LF = 0x0a;

export interface LogFileOptions {
  /** Maximum UTF-8 bytes per file. A record larger than this is cut to fit, except by the incident
   * sink, which refuses it. */
  readonly maxBytes?: number;
  /** Number of files including the active file. Defaults to 3. */
  readonly keepFiles?: number;
  /** On write, prune entire files last modified at least this many milliseconds ago. */
  readonly maxAgeMs?: number;
  /** Replaces the default masking of a record's time, source, message and ids. */
  readonly redact?: LogRedactor;
}

/** Host values kept beside a record, for example an incident's own identifiers. */
export type LogFields = Readonly<Record<string, unknown>>;

/** A record's own keys. Host `extra` fields of these names are left out, never written over them. */
const BUILT_IN_KEYS: ReadonlySet<string> = new Set([
  "seq", "at", "level", "source", "message", "event", "errorCode", "errorId", "runId", "traceId", "spanId",
  "release", "environment", "ingressId", "fields",
]);

export interface LogFileSink {
  /** Redacts the entry before writing. Returns false when the record is dropped. One too big for a file
   * is written cut short, and says so; it is dropped only when not even that fits.
   * `fields` are the host's own values, stored redacted under the record's `fields` key. */
  write(required: { entry: LogEntry; fields?: LogFields; extra?: LogFields }): boolean;
  // That lasts until a write succeeds. Records are dropped meanwhile, and one is tried after a short wait.
  /** A filesystem failure disables this instance. The caller can continue using the ring. */
  isHealthy(): boolean;
  /** How many records were cut to fit. */
  readonly cutCount?: () => number;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function openLog(filePath: string): number | undefined {
  try {
    return openSync(filePath, "r");
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

function logPath(filePath: string, age: number): string {
  return age === 0 ? filePath : `${filePath}.${age}`;
}

function rotateLog(filePath: string, keepFiles: number): void {
  if (keepFiles === 1) {
    unlinkSync(filePath);
    return;
  }
  for (let age = keepFiles - 2; age >= 0; age -= 1) {
    try {
      renameSync(logPath(filePath, age), logPath(filePath, age + 1));
    } catch (error) {
      if (age === 0 || !isMissing(error)) throw error;
    }
  }
}

function prepareLog(filePath: string, keepFiles: number): { size: number; partialLine: boolean } {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Prune older generations if the host lowered the retention limit between restarts.
  const prefix = `${basename(filePath)}.`;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue;
    const generation = name.slice(prefix.length);
    if (/^[1-9][0-9]*$/.test(generation) && Number(generation) >= keepFiles) {
      unlinkSync(resolve(dir, name));
    }
  }
  const fd = openLog(filePath);
  if (fd === undefined) return { size: 0, partialLine: false };
  try {
    const { size } = fstatSync(fd);
    if (size === 0) return { size, partialLine: false };
    const lastByte = Buffer.alloc(1);
    readSync(fd, lastByte, 0, 1, size - 1);
    return { size, partialLine: lastByte[0] !== LF };
  } finally {
    closeSync(fd);
  }
}

function createLogFileCapture(
  { filePath }: { filePath: string },
  { maxBytes = DEFAULT_MAX_BYTES, keepFiles = DEFAULT_KEEP_FILES, maxAgeMs, redact }: LogFileOptions = {},
) {
  const mask = redact ? (text: string) => redact({ text }) : redactLogText;
  validateLogLimit("maxBytes", maxBytes);
  validateLogLimit("keepFiles", keepFiles);
  const activePath = resolve(filePath);
  const prune = logExpiry(activePath, keepFiles, maxAgeMs);
  let state: ReturnType<typeof prepareLog> | undefined;
  const retry = createWriteRetry<true>();
  let cuts = 0;

  function writeLine({ line, bytes }: EncodedLogEntry): boolean {
    if (retry.waiting()) return false;
    try {
      if (prune()) state = undefined;
      state ??= prepareLog(activePath, keepFiles);
      // A restart after a torn write must start the next record on its own line.
      if (state.partialLine || state.size + bytes > maxBytes) {
        rotateLog(activePath, keepFiles);
        state = { size: 0, partialLine: false };
      }
      // A synchronous append reaches the OS before a process can exit. Leave flushing to the OS.
      appendFileSync(activePath, line, { mode: 0o600 });
      state.size += bytes;
      retry.succeeded();
      return true;
    } catch {
      if (state) dropTornTail({ path: activePath, size: state.size });
      // Read the file again on the next try: this one can have stopped part-way.
      state = undefined;
      retry.failed(true);
      return false;
    }
  }

  function writeFitted(fitted: FittedLogRecord<unknown> | undefined): boolean {
    if (fitted === undefined || !writeLine(fitted)) return false;
    if (fitted.cut) cuts += 1;
    return true;
  }

  const writeEntry = (record: LogEntry & { readonly fields?: unknown }, extraKeys: readonly string[] = []) =>
    writeFitted(fitLogEntry(record, maxBytes, { extraKeys }));
  const sink: LogFileSink = {
    write: ({ entry, fields, extra }) => {
      const top = redactedExtra(extra);
      return writeEntry({ ...top, ...redactedEntry(entry, fields, mask) }, Object.keys(top));
    },
    isHealthy: retry.isHealthy,
    cutCount: () => cuts,
  };
  return { sink, writeEntry, writeText: (text: string) => writeFitted(fitLine(text, maxBytes)) };
}

/** A plain line, cut like any other record when it is too long for a file. */
function fitLine(text: string, maxBytes: number): FittedLogRecord<string> | undefined {
  const fitted = (next: string, cut: boolean) => ({ record: next, cut, line: `${next}\n`, bytes: Buffer.byteLength(next) + 1 });
  const whole = fitted(text, false);
  if (whole.bytes <= maxBytes) return whole;
  return cutToFit({ text, maxBytes, encode: next => fitted(next, true) });
}

/** Creates a synchronous JSONL sink. Use one writer per file path. Rotation moves each generation
 * with an atomic rename before appending the new record. New files are owner-only on POSIX.
 */
export function createRotatingLogFileSink(required: { filePath: string }, options: LogFileOptions = {}): LogFileSink {
  return createLogFileCapture(required, options).sink;
}

function redactedRecord(entry: LogEntry, mask: (text: string) => string = redactLogText): LogEntry {
  const { event, errorCode } = entry;
  return {
    seq: entry.seq, at: mask(entry.at), ...redactLogInput(entry, mask),
    ...(event === undefined ? {} : { event: mask(event) }),
    ...(errorCode === undefined ? {} : { errorCode: errorCode === null ? null : mask(errorCode) }),
  };
}

/** Field names count as labels, so a value under `password` is masked whatever its shape.
 * Contact details are masked, as they are in the rest of the log. */
function redactedFields(fields: LogFields | undefined): object {
  return fields === undefined ? {} : { fields: redactValue({ value: fields }) };
}

function redactedEntry(entry: LogEntry, fields: LogFields | undefined, mask: (text: string) => string): LogEntry & { readonly fields?: unknown } {
  return { ...redactedRecord(entry, mask), ...redactedFields(fields) };
}

/** Host fields for the record's top level, masked like `fields`. */
function redactedExtra(extra: LogFields | undefined): LogFields {
  if (extra === undefined) return {};
  const own = Object.fromEntries(Object.entries(extra).filter(([key]) => !BUILT_IN_KEYS.has(key)));
  return redactValue({ value: own }) as LogFields;
}

/** The host's top-level fields of a record read back from a log file. */
export function hostLogFields({ record }: { record: object }, _optional: Record<string, never> = {}): LogFields {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !BUILT_IN_KEYS.has(key)));
}

export interface TextLogSink {
  /** Redacts one line and appends it as written, with no added timestamp or level. Returns false
   * when the line is dropped. A trailing newline is optional. */
  write(required: { line: string }): boolean;
  // That lasts until a write succeeds, as for LogFileSink.
  /** A filesystem failure disables this instance. */
  isHealthy(): boolean;
  /** How many lines were cut to fit. */
  readonly cutCount?: () => number;
}

/** The plain-line form of {@link createRotatingLogFileSink}, with the same rotation, size limits
 * and file permissions. A private key written over several calls stays masked.
 */
export function createRotatingTextLogSink(required: { filePath: string }, options: LogFileOptions = {}): TextLogSink {
  const { sink, writeText } = createLogFileCapture(required, options);
  const keys = createPrivateKeyLineRedactor({});
  return {
    write({ line }) {
      const text = line.replace(/\r?\n$/, "");
      const visible = keys.redact({ text });
      // A line inside a key block leaves nothing to write, which is not a dropped record.
      if (visible === "" && text !== "") return sink.isHealthy();
      return writeText(redactLogText(visible));
    },
    isHealthy: sink.isHealthy,
    cutCount: sink.cutCount!,
  };
}

export class IncidentWriteError extends Error {
  constructor(readonly reason: "record-too-large" | "storage-failure", options?: ErrorOptions) {
    super("Could not persist incident record", options);
    this.name = "IncidentWriteError";
  }
}

/** Structured correlation fields supplied by the host that issued the incident. */
export type IncidentLogMetadata = ServerLogMetadata & Partial<IngressReceipt>;

function encodeIncidentEntry(
  entry: LogEntry, metadata?: IncidentLogMetadata, fields?: LogFields, extra?: LogFields,
): EncodedLogEntry {
  const { ingressId } = metadata ?? {};
  const record = {
    ...redactedExtra(extra),
    ...redactedRecord(entry),
    ...redactedFields(fields),
    ingressId: ingressId === undefined ? undefined : redactLogText(ingressId),
    // Only the ids the metadata has: it must not erase one the line was logged with.
    ...logMetadataOf(metadata ?? {}, redactLogText),
  };
  return encodeLogEntry(record);
}

export interface DurableIncidentFileSink {
  /** Resolves only after the record has been flushed. Rejects with IncidentWriteError on failure, and
   * again for a short wait after it, when the disk is not tried. */
  write(input: { entry: LogEntry; metadata?: IncidentLogMetadata; fields?: LogFields; extra?: LogFields }): Promise<void>;
}

async function syncIncidentDirectories(directory: string, firstCreated: string | undefined): Promise<void> {
  // Windows does not expose directory handles that Node can fsync.
  if (process.platform === "win32") return;
  const last = firstCreated === undefined ? directory : dirname(firstCreated);
  for (let path = directory; ; path = dirname(path)) {
    const handle = await open(path, "r");
    try { await handle.sync(); } finally { await handle.close(); }
    // A newly created directory's parent must also persist its directory entry.
    if (path === last) return;
  }
}

/** Creates an acknowledged, rotating JSONL writer. Give each path a single sink. */
export function createDurableIncidentFileSink(
  { filePath }: { filePath: string },
  { maxBytes = DEFAULT_MAX_BYTES, keepFiles = DEFAULT_KEEP_FILES, maxAgeMs }: LogFileOptions = {},
): DurableIncidentFileSink {
  validateLogLimit("maxBytes", maxBytes);
  validateLogLimit("keepFiles", keepFiles);
  const activePath = resolve(filePath);
  const directory = dirname(activePath);
  const prune = logExpiry(activePath, keepFiles, maxAgeMs);
  let state: ReturnType<typeof prepareLog> | undefined;
  let queue = Promise.resolve();
  const retry = createWriteRetry<IncidentWriteError>();

  async function persist(entry: EncodedLogEntry): Promise<void> {
    const failed = retry.waiting();
    if (failed) throw failed;
    if (entry.bytes > maxBytes) throw new IncidentWriteError("record-too-large");
    try {
      const firstCreated = await mkdir(directory, { recursive: true, mode: 0o700 });
      if (prune()) state = undefined;
      state ??= prepareLog(activePath, keepFiles);
      // Separate a partial record left by a previous failure from the next acknowledged record.
      if (state.partialLine || state.size + entry.bytes > maxBytes) {
        rotateLog(activePath, keepFiles);
        state = { size: 0, partialLine: false };
      }
      await appendFile(activePath, entry.line, { mode: 0o600, flush: true });
      await syncIncidentDirectories(directory, firstCreated);
      state.size += entry.bytes;
      retry.succeeded();
    } catch (cause) {
      if (state) dropTornTail({ path: activePath, size: state.size });
      // A storage failure can leave a partial append or rotation. Restart from disk with a new sink.
      /* The sink now does that itself: without its state, the next try reads the file again. */
      state = undefined;
      const failure = new IncidentWriteError("storage-failure", { cause });
      retry.failed(failure);
      throw failure;
    }
  }

  return {
    async write({ entry, metadata, fields, extra }) {
      const encoded = encodeIncidentEntry(entry, metadata, fields, extra);
      const result = queue.then(() => persist(encoded));
      // The caller receives the rejection, while subsequent queued writes still settle.
      queue = result.catch(() => {});
      return result;
    },
  };
}

interface TailLines {
  readonly maxLines: number;
  readonly lines: string[];
  suffix: Buffer[];
}

function readTailChunk(fd: number, start: number, end: number): Buffer {
  const chunk = Buffer.allocUnsafe(end - start);
  const bytesRead = readSync(fd, chunk, 0, chunk.length, start);
  if (bytesRead !== chunk.length) throw new Error("Log file changed while reading its tail");
  return chunk;
}

function emitTailLine(prefix: Buffer, tail: TailLines): void {
  // Reassemble the entire line as bytes before decoding any split UTF-8 characters.
  const line = tail.suffix.length ? Buffer.concat([prefix, ...tail.suffix.reverse()]) : prefix;
  tail.lines.push(line.toString("utf8").replace(/\r$/, ""));
  tail.suffix = [];
}

/** Scans one chunk backwards and returns true when the line limit is reached. */
function scanTailChunk(chunk: Buffer, endsAtEof: boolean, tail: TailLines): boolean {
  let lineEnd = chunk.length;
  for (let index = lineEnd - 1; index >= 0; index -= 1) {
    if (chunk[index] !== LF) continue;
    // A terminal delimiter does not add a line; interior blank lines do.
    if (!endsAtEof || index !== chunk.length - 1) emitTailLine(chunk.subarray(index + 1, lineEnd), tail);
    if (tail.lines.length === tail.maxLines) return true;
    lineEnd = index;
  }
  if (lineEnd > 0) tail.suffix.push(chunk.subarray(0, lineEnd));
  return false;
}

/** Adds complete lines newest first, reading backwards in chunks from a single open file. */
function collectTail(filePath: string, maxLines: number, lines: string[], budget: number): number {
  const fd = openLog(filePath);
  if (fd === undefined) return budget;
  try {
    const { size } = fstatSync(fd);
    if (size === 0) return budget;
    const tail: TailLines = { maxLines, lines, suffix: [] };
    let end = size;
    const floor = Math.max(0, size - budget);
    while (end > floor) {
      const start = Math.max(floor, end - READ_CHUNK_BYTES);
      const chunk = readTailChunk(fd, start, end);
      if (scanTailChunk(chunk, end === size, tail)) return budget - (size - start);
      end = start;
    }
    // Only the actual start of the file proves the earliest buffered line is whole.
    if (floor === 0) emitTailLine(Buffer.alloc(0), tail);
    return budget - (size - floor);
  } finally {
    closeSync(fd);
  }
}

/** Reads up to the last N lines, oldest first, from the active log and its numbered archives.
 * At most maxBytes (default 5 MB) are read across all generations. A line cut by the
 * byte budget is omitted. Missing files are skipped. Read errors surface to the caller. Use the same retention as the writer.
 */
export function readLogFileTail(
  { filePath }: { filePath: string },
  { maxLines = 100, keepFiles = DEFAULT_KEEP_FILES, maxBytes = DEFAULT_MAX_BYTES }: { maxLines?: number; keepFiles?: number; maxBytes?: number } = {},
): string[] {
  validateLogLimit("maxLines", maxLines, 0);
  validateLogLimit("keepFiles", keepFiles);
  validateLogLimit("maxBytes", maxBytes, 0);
  const lines: string[] = [];
  let remaining = maxBytes;
  for (let age = 0; age < keepFiles && lines.length < maxLines && remaining > 0; age += 1) {
    remaining = collectTail(logPath(filePath, age), maxLines, lines, remaining);
  }
  return lines.reverse();
}

/** The newest whole records of the active log and its archives, oldest first. Null when no log file
 * exists, so a reader can tell "nothing recorded" from "no lines". Lines that are not records are
 * skipped. The limits are those of {@link readLogFileTail}, except 2,000 lines by default. */
export function readLogFileEntries(
  { filePath }: { filePath: string },
  { maxLines = 2_000, keepFiles = DEFAULT_KEEP_FILES, maxBytes = DEFAULT_MAX_BYTES }: { maxLines?: number; keepFiles?: number; maxBytes?: number } = {},
): LogEntry[] | null {
  const exists = Array.from({ length: keepFiles }, (_, age) => logPath(filePath, age)).some(path => existsSync(path));
  if (!exists) return null;
  return readLogFileIncidents({ filePath }, { maxLines, keepFiles, maxBytes }).incidents;
}

/** A record read back from an incident or JSON log file. `fields` are the host's own values. */
export type LogIncident = LogEntry & IncidentLogMetadata & { readonly fields?: LogFields };

export interface LogIncidentRead {
  /** Oldest first. */
  readonly incidents: LogIncident[];
  /** Lines in the tail that are not a whole record: broken, half-written or foreign. */
  readonly skipped: number;
}

function parseIncident(line: string): LogIncident | undefined {
  let value: unknown;
  try { value = JSON.parse(line); } catch { return undefined; }
  if (typeof value !== "object" || value === null) return undefined;
  const { seq, at, level, source, message } = value as Record<string, unknown>;
  const whole = typeof seq === "number" && [at, level, source, message].every(part => typeof part === "string");
  return whole ? value as LogIncident : undefined;
}

/** readLogFileTail, parsed. A line that does not parse is counted, never thrown; read errors still surface. */
export function readLogFileIncidents(
  required: { filePath: string },
  optional: { maxLines?: number; keepFiles?: number; maxBytes?: number } = {},
): LogIncidentRead {
  const incidents: LogIncident[] = [];
  let skipped = 0;
  for (const line of readLogFileTail(required, optional)) {
    if (line.trim() === "") continue;
    const incident = parseIncident(line);
    if (incident) incidents.push(incident);
    else skipped += 1;
  }
  return { incidents, skipped };
}

export interface ConsoleLogFileOptions extends Pick<InstallConsoleTeeOptional, "target" | "source" | "correlate" | "formatLine"> {
  readonly buffer?: LogBufferOptions;
  readonly file?: LogFileOptions;
}

/** Installs one tee on the target console and sends each redacted record to both destinations. */
export function installConsoleLogFile(
  required: { filePath: string },
  { target, source = "server", correlate, formatLine, buffer, file }: ConsoleLogFileOptions = {},
): { buffer: LogBuffer; file: LogFileSink; uninstall: () => void } {
  const memory = createLogBufferCapture(buffer);
  const disk = createLogFileCapture(required, file);
  const mask = buffer?.redact ?? (({ text }: { text: string }) => redactLogText(text));
  const untee = installConsoleTee({
    buffer: {
      append(input) {
        disk.writeEntry(memory.appendRedacted(input).entry);
      },
    },
  }, {
    ...(target === undefined ? {} : { target }),
    ...(correlate === undefined ? {} : { correlate }),
    ...(formatLine === undefined ? {} : { formatLine }),
    source: mask({ text: source }),
    redact: ({ text }) => mask({ text }),
  });
  let installed = true;
  return {
    buffer: memory.buffer,
    file: disk.sink,
    uninstall() {
      if (!installed) return;
      untee();
      installed = false;
    },
  };
}
