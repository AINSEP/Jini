import { errorMessageOf } from '@jini-ai/core/primitives';
/** @module agent-protocol/pi-rpc/session
 * Attaches a pi `--mode rpc` session to an already-spawned child process.
 * Owns prompt delivery, image forwarding (with count and
 * byte budgets), extension-UI auto-resolution, and abort signalling.
 * Consumes `createJsonLineStream` from core/ and `mapPiRpcEvent` from pi-rpc/events.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { Writable } from 'node:stream';
import { createJsonLineStream } from '../core/json-line-stream.js';
import { mapPiRpcEvent } from './events.js';
import type { JsonRecord, SendAgentEvent } from './internal.js';
import { errorCode, getRecord } from './internal.js';

/** A base64-encoded image object in pi's RPC prompt format. */
export type PiImagePayload = {
  type: 'image';
  data: string;
  mimeType: string;
};
/** Options for `attachPiRpcSession`. All fields map directly to the pi RPC protocol. */
export type PiRpcSessionOptions = {
  child: ChildProcess;
  prompt: string;
  model?: string | null;
  send: SendAgentEvent;
  imagePaths?: string[];
  uploadRoot?: string;
  /** Explicit post-completion grace period before SIGTERM. Native hosts resolve env defaults. */
  gracefulShutdownMs?: number;
};
/** Handle returned by `attachPiRpcSession` for querying run state and requesting abort. */
export type PiRpcSession = {
  hasFatalError(): boolean;
  abort(): void;
};
// Image forwarding budgets to prevent large synchronous base64 work.
/** Maximum number of images forwarded per prompt turn. */
export const MAX_IMAGE_COUNT = 10;
/** Total byte ceiling for all images forwarded in one prompt turn. */
export const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB
/** File extensions accepted in pi's `images` RPC field. */
const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
export const ALLOWED_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(Object.keys(IMAGE_MIME_TYPES));
/** Extension UI methods that expect no response — silently consumed without reply. */
export const FIRE_AND_FORGET_METHODS: ReadonlySet<string> = new Set([
  'setStatus',
  'setWidget',
  'notify',
  'setTitle',
  'set_editor_text',
]);
/**
 * Writes a JSON-RPC response to pi's stdin for an `extension_ui_request` event,
 * keeping pi unblocked without surfacing an interactive dialog to the daemon caller.
 * Fire-and-forget methods are silently consumed. Dialog methods are auto-resolved:
 * `confirm` → `{ confirmed: true }`; select/input/editor → first option or cancelled.
 *
 * @param writable - The child process stdin stream.
 * @param raw      - The parsed `extension_ui_request` RPC object from pi's stdout.
 */
// select: pick the first option if available, else cancel.
export function firstDialogOptionResult({ opts }: { opts: unknown }, _optional: Record<string, never> = {}): Record<string, unknown> {
  if (!Array.isArray(opts) || opts.length === 0) return { cancelled: true };
  const first = opts[0];
  return typeof first === 'string'
    ? { value: first }
    : { value: getRecord({ value: first })?.label ?? getRecord({ value: first })?.value ?? '' };
}

export function replyExtensionUi({ writable, raw }: { writable: Writable; raw: JsonRecord }, _optional: Record<string, never> = {}): void {
  if (raw?.id == null) return;

  // Fire-and-forget: no response expected. Silently consume.
  if (typeof raw.method === 'string' && FIRE_AND_FORGET_METHODS.has(raw.method)) return;

  // Dialog methods: auto-resolve to keep pi unblocked.
  // confirm → true, select/input/editor → empty-ish default
  const result =
    raw.method === 'confirm'
      ? { confirmed: true }
      : firstDialogOptionResult({ opts: getRecord({ value: raw.params })?.options ?? raw.options });

  writable.write(
    `${JSON.stringify({ type: 'extension_ui_response', id: raw.id, ...result })}\n`,
  );
}
export function piImageMimeType({ ext }: { ext: string }, _optional: Record<string, never> = {}): string {
  return Object.hasOwn(IMAGE_MIME_TYPES, ext) ? IMAGE_MIME_TYPES[ext]! : 'image/jpeg';
}

// Re-verify the resolved path stays inside the upload root. Without this, a
// path that passed server.ts's safeImages prefix check (under UPLOAD_DIR)
// could be a symlink pointing to a file outside UPLOAD_DIR, and we'd
// read/base64-forward it to pi.
// Exported for direct testing: the `+ path.sep` is load-bearing and easy to
// drop in a later edit, so it is pinned by its own unit test rather than only
// exercised through `tryReadImagePayload`.
export function isPathUnderRoot({ realPath, resolvedRoot }: { realPath: string; resolvedRoot: string }, _optional: Record<string, never> = {}): boolean {
  return realPath === resolvedRoot || realPath.startsWith(resolvedRoot + path.sep);
}

/**
 * Validates and reads one candidate image path for pi's `images` prompt
 * field: resolves symlinks, re-verifies the resolved path is a regular file
 * under `uploadRoot`, checks the extension allowlist, and enforces the
 * remaining total-byte budget. Returns `null` for any rejection or read
 * failure rather than throwing, so one bad image never fails the whole run.
 */
export function tryReadImagePayload(
  { imgPath, uploadRoot, totalBytesSoFar }: { imgPath: unknown; uploadRoot: string | undefined; totalBytesSoFar: number }, _optional: Record<string, never> = {},
): { payload: PiImagePayload; size: number } | null {
  if (typeof imgPath !== 'string' || !imgPath.length) return null;
  try {
    // Resolve symlinks and verify it's a regular file.
    const realPath = fs.realpathSync(imgPath);
    const stat = fs.statSync(realPath);
    if (!stat.isFile()) return null;

    if (uploadRoot) {
      const resolvedRoot = fs.realpathSync(uploadRoot);
      if (!isPathUnderRoot({ realPath, resolvedRoot })) return null;
    }

    const ext = path.extname(realPath).toLowerCase();
    if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) return null;

    // Enforce total byte budget.
    if (totalBytesSoFar + stat.size > MAX_TOTAL_IMAGE_BYTES) return null;

    const buf = fs.readFileSync(realPath);
    return {
      payload: { type: 'image', data: buf.toString('base64'), mimeType: piImageMimeType({ ext }) },
      size: stat.size,
    };
  } catch {
    // Skip unreadable images rather than failing the entire run.
    // Filesystem errors can contain private paths; report only the fixed diagnostic.
    console.warn('[pi-rpc] Image attachment could not be read; skipping it.');
    return null;
  }
}

/**
 * Builds pi's base64-encoded `images` prompt payload from `imagePaths`,
 * subject to `MAX_IMAGE_COUNT` and `MAX_TOTAL_IMAGE_BYTES` budgets to
 * prevent large synchronous base64 reads from blocking the event loop. The
 * daemon's safeImages guard already validated that each path exists under
 * UPLOAD_DIR; see {@link tryReadImagePayload} for the per-path re-checks.
 */
export function buildPiImagePayloads({ imagePaths, uploadRoot }: { imagePaths: string[] | undefined; uploadRoot: string | undefined }, _optional: Record<string, never> = {}): PiImagePayload[] {
  const images: PiImagePayload[] = [];
  if (!Array.isArray(imagePaths) || imagePaths.length === 0) return images;
  let totalBytes = 0;
  for (const imgPath of imagePaths) {
    if (images.length >= MAX_IMAGE_COUNT) break;
    const read = tryReadImagePayload({ imgPath, uploadRoot, totalBytesSoFar: totalBytes });
    if (read) {
      images.push(read.payload);
      totalBytes += read.size;
    }
  }
  return images;
}

/** Correlates prompt rejection without treating unrelated or null IDs as prompt replies. */
export function handlePiResponseMessage({
  raw,
  promptRpcId,
  fail,
}: {
  raw: JsonRecord;
  promptRpcId: number | null;
  fail: (message: string, code?: string) => void;
}, _optional: Record<string, never> = {}): void {
  if (typeof promptRpcId === 'number' && raw.id === promptRpcId && raw.success === false) {
    fail(`prompt rejected: ${String(raw.error ?? 'unknown')}`);
  }
}

/**
 * Attaches the daemon's run lifecycle to an already-spawned `pi --mode rpc` child process.
 *
 * Responsibilities:
 * - Encodes and forwards `imagePaths` as base64 in the `prompt` RPC command, subject to
 *   `MAX_IMAGE_COUNT` and `MAX_TOTAL_IMAGE_BYTES` budgets. Symlinks are resolved via
 *   `realpathSync` and re-verified against `uploadRoot` to prevent path-escape attacks.
 * - Streams pi's stdout through `createJsonLineStream`, delegating each parsed object to
 *   `mapPiRpcEvent` for typed SSE event dispatch, and auto-resolving extension-UI requests
 *   via `replyExtensionUi` so pi does not block waiting for interactive dialogs.
 * - On `agent_end`, closes stdin and schedules the configured SIGTERM fallback.
 *
 * @param options - Session parameters: child process, prompt string, optional model,
 *                  image paths and upload root for symlink verification.
 * @returns A `PiRpcSession` handle with `hasFatalError` and `abort`.
 */
export function attachPiRpcSession(requiredArgs: Pick<PiRpcSessionOptions, "child" | "prompt" | "send">, optionalArgs: Omit<PiRpcSessionOptions, "child" | "prompt" | "send"> = {}): PiRpcSession {
  const options: PiRpcSessionOptions = { ...optionalArgs, ...requiredArgs };
  const { child, model, send, imagePaths, uploadRoot } = options;
  const { stdin, stdout } = child;
  if (stdin === null) {
    throw new Error('pi RPC child process is missing stdin');
  }
  if (stdout === null) {
    throw new Error('pi RPC child process is missing stdout');
  }
  const run: PiRun = {
    options, stdin, runStartedAt: Date.now(),
    finished: false, fatal: false, sentFirstToken: { value: false },
    nextRpcId: 1, stdinOpen: true, promptRpcId: null,
    images: [],
  };
  // Emit initial status with model name immediately — before pi even
  // responds — so the UI header shows the model name at session start.
  send({ event: 'agent', payload: {
    type: 'status',
    label: 'initializing',
    model: typeof model === 'string' && model ? model : null,
  } });
  wirePiStdin(run);
  // Build the images array for pi's prompt command. pi's RPC protocol
  // accepts `images` as an array of {type, data, mimeType} objects where
  // `data` is base64-encoded file contents.
  run.images = buildPiImagePayloads({ imagePaths, uploadRoot });
  sendPiPrompt(run);
  wirePiOutput({ run, child, stdout });
  return buildPiRpcSession(run);
}

/** Mutable state of one attached pi RPC session, shared by the helpers below. */
interface PiRun {
  options: PiRpcSessionOptions;
  stdin: Writable;
  runStartedAt: number;
  finished: boolean;
  fatal: boolean;
  sentFirstToken: { value: boolean };
  nextRpcId: number;
  stdinOpen: boolean;
  // Correlate a rejection with the prompt we sent.
  promptRpcId: number | null;
  images: PiImagePayload[];
}

function sendPiCommand({ run, type }: { run: PiRun; type: string }, { params = {} }: { params?: JsonRecord } = {}): number | null {
  if (!run.stdinOpen) return null;
  const id = run.nextRpcId;
  run.nextRpcId += 1;
  run.stdin.write(`${JSON.stringify({ id, type, ...params })}\n`);
  return id;
}

function sendPiPrompt(run: PiRun): void {
  run.promptRpcId = sendPiCommand({ run, type: 'prompt' }, {
    params: {
    message: run.options.prompt,
    ...(run.images.length > 0 ? { images: run.images } : {}),
  },
  });
}

function failPi({ run, message }: { run: PiRun; message: string }, { code }: { code?: string } = {}): void {
  if (run.finished) return;
  run.finished = true;
  run.fatal = true;
  run.options.send({ event: 'error', payload: { message, ...(code ? { code } : {}) } });
  if (!run.options.child.killed) run.options.child.kill('SIGTERM');
}

function wirePiStdin(run: PiRun): void {
  run.stdin.on('error', (err: unknown) => {
    if (errorCode({ err }) !== 'EPIPE') {
      failPi({ run, message: `stdin: ${errorMessageOf({ error: err })}` });
    }
  });
  run.stdin.on('close', () => {
    run.stdinOpen = false;
  });
}

function handlePiAgentEnd(run: PiRun): void {
  const { child, gracefulShutdownMs = 5000 } = run.options;
  run.finished = true;
  // pi's RPC process stays alive after agent_end (designed for
  // multi-prompt sessions). The daemon's /api/chat is single-shot,
  // so close stdin and let the process exit naturally, or kill it
  // after a grace period.
  try {
    run.stdin.end();
  } catch (err: unknown) {
    failPi({ run, message: `stdin close: ${errorMessageOf({ error: err })}` });
  }
  // Grace period before SIGTERM lets resource-constrained machines drain a slow event loop.
  // The host supplies timing explicitly, resolving PI_GRACEFUL_SHUTDOWN_MS at composition.
  setTimeout(() => {
    if (!child.killed) child.kill('SIGTERM');
  }, gracefulShutdownMs);
}

function handlePiMessage({ run, raw: value }: { run: PiRun; raw: unknown }): void {
  const raw = getRecord({ value });
  if (!raw) return;
  // Once finished (agent_end or abort), stop processing — the run is
  // over, so no more agent events should be emitted. We still drain
  // stdout via parser.feed() so the pipe doesn't break; we just skip
  // acting on the parsed objects.
  if (run.finished) return;

  // Extension UI requests: auto-resolve to keep pi unblocked.
  if (raw.type === 'extension_ui_request') {
    replyExtensionUi({ writable: run.stdin, raw });
    return;
  }

  if (raw.type === 'response') {
    handlePiResponseMessage({
      raw,
      promptRpcId: run.promptRpcId,
      fail: (message, code) => failPi({ run, message }, code === undefined ? {} : { code }),
    });
    return;
  }

  // Agent events: delegate to the pure mapper.
  const result = mapPiRpcEvent({ raw: raw, send: run.options.send, ctx: { runStartedAt: run.runStartedAt, sentFirstToken: run.sentFirstToken } });
  if (result === 'agent_end') {
    handlePiAgentEnd(run);
  }
}

// ---- Inbound: parse stdout events ----
function wirePiOutput({ run, child, stdout }: {
  run: PiRun;
  child: ChildProcess;
  stdout: NonNullable<ChildProcess['stdout']>;
}): void {
  const parser = createJsonLineStream({
    onMessage: ({ message: raw }: { message: unknown }) => handlePiMessage({ run, raw }),
  }, { onError: error => failPi({ run, message: `parser: ${error.message}` }) });
  stdout.on('data', (chunk: Buffer | string) => {
    try {
      parser.feed({ chunk: typeof chunk === 'string' ? chunk : chunk.toString('utf8') });
    } catch (err) {
      failPi({ run, message: `parser: ${errorMessageOf({ error: err })}` });
    }
  });
  stdout.on('close', () => parser.flush());
  child.on('error', (err: unknown) => failPi({ run, message: errorMessageOf({ error: err }) }));
}

function buildPiRpcSession(run: PiRun): PiRpcSession {
  return {
    hasFatalError() {
      return run.fatal;
    },
    abort() {
      // Send RPC abort so pi can clean up gracefully (flush logs,
      // finalize session files, etc.). The termination guarantee
      // (SIGTERM fallback) is owned by the caller (runs.cancel()),
      // not by this method.
      if (run.finished || run.options.child.killed) return;
      run.finished = true;
      sendPiCommand({ run, type: 'abort' });
    },
  };
}
