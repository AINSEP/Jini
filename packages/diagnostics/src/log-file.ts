import { Buffer } from "node:buffer";
import {
  appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync, readdirSync, renameSync, unlinkSync,
} from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { installConsoleTee, type InstallConsoleTeeOptional } from "./console-tee.js";
import {
  createLogBufferCapture, encodeLogEntry, redactLogInput, redactLogText, validateLogLimit,
  type EncodedLogEntry, type LogBuffer, type LogBufferOptions, type LogEntry,
} from "./log-buffer.js";

export { createLogBuffer, type LogBuffer, type LogBufferOptions, type LogEntry, type LogInput } from "./log-buffer.js";

const DEFAULT_MAX_BYTES = 5_000_000;
const DEFAULT_KEEP_FILES = 3;
const READ_CHUNK_BYTES = 64 * 1024;
const LF = 0x0a;

export interface LogFileOptions {
  /** Maximum UTF-8 bytes per file. An encoded record larger than this is dropped whole. */
  readonly maxBytes?: number;
  /** Number of files including the active file. Defaults to 3. */
  readonly keepFiles?: number;
}

export interface LogFileSink {
  /** Redacts the entry before writing. Returns false when the record is dropped. */
  write(required: { entry: LogEntry }): boolean;
  /** A filesystem failure disables this instance. The caller can continue using the ring. */
  isHealthy(): boolean;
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
  { maxBytes = DEFAULT_MAX_BYTES, keepFiles = DEFAULT_KEEP_FILES }: LogFileOptions = {},
) {
  validateLogLimit("maxBytes", maxBytes);
  validateLogLimit("keepFiles", keepFiles);
  const activePath = resolve(filePath);
  let state: ReturnType<typeof prepareLog> | undefined;
  let healthy = true;

  function writeRedacted({ line, bytes }: EncodedLogEntry): boolean {
    if (!healthy || bytes > maxBytes) return false;
    try {
      state ??= prepareLog(activePath, keepFiles);
      // A restart after a torn write must start the next record on its own line.
      if (state.partialLine || state.size + bytes > maxBytes) {
        rotateLog(activePath, keepFiles);
        state = { size: 0, partialLine: false };
      }
      // A synchronous append reaches the OS before a process can exit. Leave flushing to the OS.
      appendFileSync(activePath, line, { mode: 0o600 });
      state.size += bytes;
      return true;
    } catch {
      healthy = false;
      return false;
    }
  }

  const sink: LogFileSink = {
    write: ({ entry }) => writeRedacted(encodeLogEntry({
      seq: entry.seq,
      at: redactLogText(entry.at),
      ...redactLogInput(entry),
    })),
    isHealthy: () => healthy,
  };
  return { sink, writeRedacted };
}

/** Creates a synchronous JSONL sink. Use one writer per file path. Rotation moves each generation
 * with an atomic rename before appending the new record. New files are owner-only on POSIX.
 */
export function createRotatingLogFileSink(required: { filePath: string }, options: LogFileOptions = {}): LogFileSink {
  return createLogFileCapture(required, options).sink;
}

/** Adds complete lines newest first, reading backwards in chunks from a single open file. */
function collectTail(filePath: string, maxLines: number, lines: string[]): void {
  const fd = openLog(filePath);
  if (fd === undefined) return;
  try {
    const { size } = fstatSync(fd);
    if (size === 0) return;
    let end = size;
    let suffix: Buffer[] = [];

    function emit(prefix: Buffer): void {
      const line = suffix.length ? Buffer.concat([prefix, ...suffix.reverse()]) : prefix;
      lines.push(line.toString("utf8").replace(/\r$/, ""));
      suffix = [];
    }

    while (end > 0) {
      const start = Math.max(0, end - READ_CHUNK_BYTES);
      const chunk = Buffer.allocUnsafe(end - start);
      let lineEnd = readSync(fd, chunk, 0, chunk.length, start);
      if (lineEnd !== chunk.length) throw new Error("Log file changed while reading its tail");
      for (let index = lineEnd - 1; index >= 0; index -= 1) {
        if (chunk[index] !== LF) continue;
        // A terminal delimiter does not add a line; interior blank lines do.
        if (start + index !== size - 1) emit(chunk.subarray(index + 1, lineEnd));
        if (lines.length === maxLines) return;
        lineEnd = index;
      }
      if (lineEnd > 0) suffix.push(chunk.subarray(0, lineEnd));
      end = start;
    }
    emit(Buffer.alloc(0));
  } finally {
    closeSync(fd);
  }
}

/** Reads up to the last N lines, oldest first, from the active log and its numbered archives.
 * Missing files are skipped. Read errors surface to the caller. Use the same retention as the writer.
 */
export function readLogFileTail(
  { filePath }: { filePath: string },
  { maxLines = 100, keepFiles = DEFAULT_KEEP_FILES }: { maxLines?: number; keepFiles?: number } = {},
): string[] {
  validateLogLimit("maxLines", maxLines, 0);
  validateLogLimit("keepFiles", keepFiles);
  const lines: string[] = [];
  for (let age = 0; age < keepFiles && lines.length < maxLines; age += 1) {
    collectTail(logPath(filePath, age), maxLines, lines);
  }
  return lines.reverse();
}

export interface ConsoleLogFileOptions extends Pick<InstallConsoleTeeOptional, "target" | "source"> {
  readonly buffer?: LogBufferOptions;
  readonly file?: LogFileOptions;
}

/** Installs one tee on the target console and sends each redacted record to both destinations. */
export function installConsoleLogFile(
  required: { filePath: string },
  { target, source = "server", buffer, file }: ConsoleLogFileOptions = {},
): { buffer: LogBuffer; file: LogFileSink; uninstall: () => void } {
  const memory = createLogBufferCapture(buffer);
  const disk = createLogFileCapture(required, file);
  const untee = installConsoleTee({
    buffer: {
      append(input) {
        const { encoded } = memory.appendRedacted(input);
        disk.writeRedacted(encoded);
      },
    },
  }, {
    ...(target === undefined ? {} : { target }),
    source: redactLogText(source),
    redact: ({ text }) => redactLogText(text),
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
