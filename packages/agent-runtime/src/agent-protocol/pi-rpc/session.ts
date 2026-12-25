import { errorMessageOf } from '@jini-ai/core/primitives';
/** @module agent-protocol/pi-rpc/session
 * Attaches a pi `--mode rpc` session to an already-spawned child process.
 * Owns prompt delivery, session-file capture, image forwarding (with count and
 * byte budgets), extension-UI auto-resolution, and abort signalling.
 * Consumes `createJsonLineStream` from core/ and `mapPiRpcEvent` from pi-rpc/events.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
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
/** Generic parameter bag for a pi RPC command written to child stdin. */
type PiRpcParams = JsonRecord;
/** Options for `attachPiRpcSession`. All fields map directly to the pi RPC protocol. */
export type PiRpcSessionOptions = {
  child: ChildProcess;
  prompt: string;
  cwd?: string;
  model?: string | null;
  send: SendAgentEvent;
  imagePaths?: string[];
  uploadRoot?: string;
  parentSession?: string;
  /** Explicit post-completion grace period before SIGTERM. Native hosts resolve env defaults. */
  gracefulShutdownMs?: number;
  live?: { nextRequestId(): number; onTurnEnd(): void };
};
/** Handle returned by `attachPiRpcSession` for querying run state and requesting abort. */
export type PiRpcSession = {
  hasFatalError(): boolean;
  abort(): void;
  detach?(): void;
  getLastSessionPath(): string | null;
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
/** Snapshot of `.pi/sessions/` file metadata taken before a prompt is sent. */
type PiSessionFileSnapshot = Map<string, { mtimeMs: number; size: number }>;
/**
 * Reads `.pi/sessions/*.jsonl` entries from the given working directory,
 * returning file paths with their mtime and size. Returns an empty array
 * when the directory is absent, empty, or unreadable.
 *
 * @param cwd - Absolute path to the pi working directory; may be undefined.
 */
export function readPiSessionFiles({ cwd }: { cwd: string | undefined }, _optional: Record<string, never> = {}): Array<{ path: string; mtimeMs: number; size: number }> {
  if (typeof cwd !== 'string' || cwd.length === 0) return [];
  const sessionsDir = path.join(cwd, '.pi', 'sessions');
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: Array<{ path: string; mtimeMs: number; size: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
    try {
      const full = path.join(sessionsDir, entry.name);
      const stat = fs.statSync(full);
      files.push({ path: full, mtimeMs: stat.mtimeMs, size: stat.size });
    } catch {
      // Skip unreadable entries.
    }
  }
  return files;
}
/**
 * Takes a before-snapshot of `.pi/sessions/` to enable changed-file detection
 * after the prompt completes.
 *
 * @param cwd - Absolute path to the pi working directory; may be undefined.
 */
export function snapshotPiSessionFiles({ cwd }: { cwd: string | undefined }, _optional: Record<string, never> = {}): PiSessionFileSnapshot {
  const snapshot: PiSessionFileSnapshot = new Map();
  for (const file of readPiSessionFiles({ cwd })) {
    snapshot.set(file.path, { mtimeMs: file.mtimeMs, size: file.size });
  }
  return snapshot;
}
/**
 * Compares the current `.pi/sessions/` directory against a before-snapshot
 * and returns the path of the single changed file. Returns `null` when zero
 * or more than one file changed — concurrent pi processes are detected this
 * way to avoid associating the wrong session with this run.
 *
 * @param cwd    - Absolute path to the pi working directory; may be undefined.
 * @param before - Snapshot taken before the prompt was sent.
 * @returns Absolute path of the changed session file, or `null`.
 */
export function resolveSessionPathChangedSince(
  { cwd, before }: { cwd: string | undefined; before: PiSessionFileSnapshot }, _optional: Record<string, never> = {},
): string | null {
  const changed = readPiSessionFiles({ cwd }).filter((file) => {
    const previous = before.get(file.path);
    return !previous || file.mtimeMs > previous.mtimeMs || file.size !== previous.size;
  });
  // `changed.length === 1` guarantees `changed[0]` is defined; the non-null
  // assertion documents that instead of a `?? null` fallback that could
  // never actually be exercised.
  return changed.length === 1 ? changed[0]!.path : null;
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

/**
 * Routes one `response`-type frame from pi's RPC stdout: a rejected parent
 * session fails the run immediately (a resumed turn must not continue
 * without its prior context); an accepted parent session triggers the
 * (previously withheld) prompt send; a rejected prompt fails the run;
 * anything else (an accepted prompt, an unrelated response id) is a no-op.
 * Exported as a free function — it only reads its explicit params and never
 * touches `attachPiRpcSession`'s other session state — so it is directly
 * testable without spinning up a session.
 */
export function handlePiResponseMessage({
  raw,
  parentSessionRpcId,
  promptRpcId,
  fail,
  sendPromptCommand,
}: {
  raw: JsonRecord;
  parentSessionRpcId: number | null;
  promptRpcId: number | null;
  fail: (message: string, code?: string) => void;
  sendPromptCommand: () => void;
}, _optional: Record<string, never> = {}): void {
  if (typeof parentSessionRpcId === 'number' && raw.id === parentSessionRpcId) {
    if (raw.success === false) {
      fail(
        `parent session rejected: ${String(raw.error ?? 'unknown')}`,
        'PI_PARENT_SESSION_FAILED',
      );
      return;
    }
    sendPromptCommand();
    return;
  }
  if (typeof promptRpcId === 'number' && raw.id === promptRpcId && raw.success === false) {
    fail(`prompt rejected: ${String(raw.error ?? 'unknown')}`);
  }
}

/**
 * Attaches the daemon's run lifecycle to an already-spawned `pi --mode rpc` child process.
 *
 * Responsibilities:
 * - Sends a `new_session` RPC command (with `parentSession`) before the prompt when
 *   resuming a prior conversation, waiting for acknowledgement before the prompt is sent.
 *   This preserves conversation history across edit rounds; if the parent session is
 *   rejected, the run is failed immediately rather than continuing without prior context.
 * - Encodes and forwards `imagePaths` as base64 in the `prompt` RPC command, subject to
 *   `MAX_IMAGE_COUNT` and `MAX_TOTAL_IMAGE_BYTES` budgets. Symlinks are resolved via
 *   `realpathSync` and re-verified against `uploadRoot` to prevent path-escape attacks.
 * - Streams pi's stdout through `createJsonLineStream`, delegating each parsed object to
 *   `mapPiRpcEvent` for typed SSE event dispatch, and auto-resolving extension-UI requests
 *   via `replyExtensionUi` so pi does not block waiting for interactive dialogs.
 * - On `agent_end`, captures the changed `.pi/sessions/` file path for conversational
 *   resume, closes stdin, and schedules a SIGTERM fallback after
 *   `PI_GRACEFUL_SHUTDOWN_MS` ms (default 5000).
 *
 * @param options - Session parameters: child process, prompt string, optional model,
 *                  image paths, upload root for symlink verification, and optional
 *                  parent session path for conversation resume.
 * @returns A `PiRpcSession` handle with `hasFatalError`, `getLastSessionPath`, and `abort`.
 */
export function attachPiRpcSession(requiredArgs: Pick<PiRpcSessionOptions, "child" | "prompt" | "send">, optionalArgs: Omit<PiRpcSessionOptions, "child" | "prompt" | "send"> = {}): PiRpcSession {
  const options: PiRpcSessionOptions = { ...optionalArgs, ...requiredArgs };
  const { child, cwd, model, send, imagePaths, uploadRoot, parentSession } = options;
  const { stdin, stdout } = child;
  if (stdin === null) {
    throw new Error('pi RPC child process is missing stdin');
  }
  if (stdout === null) {
    throw new Error('pi RPC child process is missing stdout');
  }
  const run: PiRun = {
    options, stdin, runStartedAt: Date.now(), sessionFilesBeforePrompt: snapshotPiSessionFiles({ cwd }),
    finished: false, fatal: false, sentFirstToken: { value: false }, capturedSessionPath: null,
    nextRpcId: 1, stdinOpen: true, parentSessionRpcId: null, promptRpcId: null,
    images: [], detach: [],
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
  // ---- Outbound: send new_session (if parentSession provided) then prompt via RPC ----
  // If a prior session file path is provided, send new_session with
  // parentSession so pi loads the prior conversation history into the
  // new session, enabling conversational continuity across edit rounds.
  // Do not send the prompt until pi acknowledges this RPC: resumed prompts
  // intentionally contain only the latest user turn, so continuing after a
  // failed parent load would silently drop prior conversation context.
  if (parentSession) {
    run.parentSessionRpcId = sendPiCommand({ run, type: 'new_session' }, { params: { parentSession } });
  } else {
    sendPiPrompt(run);
  }
  wirePiOutput({ run, child, stdout });
  return buildPiRpcSession(run);
}

/** Mutable state of one attached pi RPC session, shared by the helpers below. */
interface PiRun {
  options: PiRpcSessionOptions;
  stdin: Writable;
  runStartedAt: number;
  sessionFilesBeforePrompt: ReturnType<typeof snapshotPiSessionFiles>;
  finished: boolean;
  fatal: boolean;
  sentFirstToken: { value: boolean };
  capturedSessionPath: string | null;
  nextRpcId: number;
  stdinOpen: boolean;
  // Track RPC ids so resume and prompt failures are attributed to the right
  // request. A resumed turn must not send the trimmed prompt until pi confirms
  // it loaded the parent session.
  parentSessionRpcId: number | null;
  promptRpcId: number | null;
  images: PiImagePayload[];
  detach: Array<() => void>;
}

function sendPiCommand({ run, type }: { run: PiRun; type: string }, { params = {} }: { params?: PiRpcParams } = {}): number | null {
  if (!run.stdinOpen) return null;
  const id = run.options.live?.nextRequestId() ?? run.nextRpcId++;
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
  // A rejected prompt ends only the current live turn.
  if (run.options.live) run.options.live.onTurnEnd();
  else if (!run.options.child.killed) run.options.child.kill('SIGTERM');
}

function wirePiStdin(run: PiRun): void {
  const onError = (err: unknown) => {
    if (errorCode({ err }) !== 'EPIPE') {
      failPi({ run, message: `stdin: ${errorMessageOf({ error: err })}` });
    }
  };
  const onClose = () => { run.stdinOpen = false; };
  run.stdin.on('error', onError);
  run.stdin.on('close', onClose);
  run.detach.push(() => {
    run.stdin.off('error', onError);
    run.stdin.off('close', onClose);
  });
}

function handlePiAgentEnd(run: PiRun): void {
  const { child, cwd, gracefulShutdownMs = 5000 } = run.options;
  run.finished = true;
  // Capture only the session file changed by this run. If another pi
  // process wrote to the shared session directory concurrently, the
  // resolver returns null instead of risking cross-conversation resume.
  run.capturedSessionPath = resolveSessionPathChangedSince({ cwd, before: run.sessionFilesBeforePrompt });
  // The live registry owns process release; agent_end only settles this run.
  if (run.options.live) {
    run.options.live.onTurnEnd();
    return;
  }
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
  // Closing stdout can flush the final event after the child's exit.
  if (child.exitCode != null || child.signalCode != null) return;
  const onExit = () => clearTimeout(timer);
  const timer = setTimeout(() => {
    child.off('exit', onExit);
    if (!child.killed) child.kill('SIGTERM');
  }, gracefulShutdownMs);
  child.once('exit', onExit);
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
      parentSessionRpcId: run.parentSessionRpcId,
      promptRpcId: run.promptRpcId,
      fail: (message, code) => failPi({ run, message }, code === undefined ? {} : { code }),
      sendPromptCommand: () => sendPiPrompt(run),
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
  // A UTF-8 character may span multiple stdout chunks.
  const decoder = new StringDecoder('utf8');
  const onData = (chunk: Buffer | string) => {
    try {
      const decoded = Buffer.isBuffer(chunk) ? decoder.write(chunk) : decoder.end() + String(chunk);
      parser.feed({ chunk: decoded });
    } catch (err) {
      failPi({ run, message: `parser: ${errorMessageOf({ error: err })}` });
    }
  };
  const onClose = () => {
    parser.feed({ chunk: decoder.end() });
    parser.flush();
  };
  const onError = (err: unknown) => failPi({ run, message: errorMessageOf({ error: err }) });
  stdout.on('data', onData);
  stdout.on('close', onClose);
  stdout.on('error', onError);
  child.on('error', onError);
  run.detach.push(() => {
    stdout.off('data', onData);
    stdout.off('close', onClose);
    stdout.off('error', onError);
    child.off('error', onError);
  });
}

function buildPiRpcSession(run: PiRun): PiRpcSession {
  return {
    detach() { for (const remove of run.detach.splice(0)) remove(); },
    hasFatalError() {
      return run.fatal;
    },
    getLastSessionPath() {
      return run.capturedSessionPath;
    },
    abort() {
      // Send RPC abort so pi can clean up gracefully (flush logs,
      // finalize session files, etc.). The termination guarantee
      // (SIGTERM fallback) is owned by the caller (runs.cancel()),
      // not by this method.
      if (run.finished || run.options.child.killed) return;
      // Keep listening for agent_end so a subsequent prompt cannot overlap the abort.
      if (!run.options.live) run.finished = true;
      sendPiCommand({ run, type: 'abort' });
    },
  };
}
