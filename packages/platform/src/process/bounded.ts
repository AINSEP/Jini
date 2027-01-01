import { startProcessTrace } from '@jini-ai/core/contracts/runtime/process';
import { spawn, type ChildProcess, type ChildProcessByStdio } from 'node:child_process';
import { isAbsolute } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

export interface ProgramRequest {
  observability?: Parameters<typeof startProcessTrace>[0]['port'];
  command: string;
  args: readonly string[];
  signal: AbortSignal;
  timeout: number;
  label: string;
  maxStdout: number;
  /** Optional cumulative stderr cap. Diagnostic retention remains bounded independently. */
  maxStderr?: number;
  stderrOutput?(chunk: string): void;
  messages: { timeout: string; overflow: string; refused: string };
  refuses?(stderr: string): boolean;
  /** Child environment. PATH defaults to an empty string and is never inherited. */
  env?: Readonly<Record<string, string>> | undefined;
  output?(chunk: string): void;
  cwd?: string | undefined;
  input?(stdin: ProgramInput): void;
  started?(pid: number): void;
}

export interface ProgramInput {
  write(text: string): void;
  end(): void;
}

type RefusalReason = 'timeout' | 'overflow' | 'refused';

export class ProgramRefusal extends Error {
  constructor(readonly reason: RefusalReason, message: string) {
    super(message);
    this.name = 'ProgramRefusal';
  }
}

export class ProgramFailure extends Error {
  readonly exitCode: number | undefined;
  readonly signal: NodeJS.Signals | undefined;
  constructor(message: string, readonly stderr: string, exit: { readonly exitCode?: number; readonly signal?: NodeJS.Signals } = {}) {
    super(message);
    this.name = 'ProgramFailure';
    this.exitCode = exit.exitCode;
    this.signal = exit.signal;
  }
}

const graceMs = 1500;
const drainMs = 2000;
const stderrBytes = 8192;
const posix = process.platform !== 'win32';
type RunningChild = ChildProcessByStdio<Writable | null, Readable, Readable>;

function launch(request: ProgramRequest): RunningChild {
  // Require a path even with an empty PATH because an empty search entry can refer to cwd.
  if (!isAbsolute(request.command)) throw new TypeError('The program path must be absolute.');
  const env = { LANG: 'C', LC_ALL: 'C', ...request.env };
  // Windows environment keys are case-insensitive. Remove aliases before setting PATH.
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH') delete (env as Record<string, string>)[key];
  }
  const options = { windowsHide: true, shell: false, detached: posix, cwd: request.cwd, env: { ...env, PATH: request.env?.PATH ?? '' } };
  return request.input
    ? spawn(request.command, [...request.args], { ...options, stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn(request.command, [...request.args], { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
}

function signalChild(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    // A detached POSIX child owns its group. Windows can only signal the child here.
    if (posix) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    // The process group may exit between the event and the signal.
  }
}

function interactiveInput(stdin: Writable): ProgramInput {
  // A program may close stdin before exiting. Its exit or abort still determines the result.
  stdin.on('error', () => undefined);
  return {
    write(text) {
      if (stdin.writable) stdin.write(text);
    },
    end() {
      if (stdin.writable) stdin.end();
    },
  };
}

function outputCollector(request: { maxStdout: number; messages: ProgramRequest['messages']; output?: ProgramRequest['output'] }) {
  const decoder = new StringDecoder('utf8');
  const buffered: string[] = [];
  let bytes = 0;
  const write = (text: string) => {
    if (!text) return;
    if (request.output) request.output(text);
    else buffered.push(text);
  };
  return {
    push(chunk: Buffer) {
      bytes += chunk.length;
      // Count bytes before decoding so the same budget applies to streamed and buffered output.
      if (bytes > request.maxStdout) throw new ProgramRefusal('overflow', request.messages.overflow);
      write(decoder.write(chunk));
    },
    result() {
      write(decoder.end());
      return buffered.join('');
    },
  };
}

function createDiagnosticOutput(request: ProgramRequest) {
  const { maxStderr, stderrOutput, messages } = request;
  // Legacy callers keep the bounded diagnostic tail without a cumulative stderr refusal.
  if (maxStderr === undefined && stderrOutput === undefined) return undefined;
  if (maxStderr === undefined || !Number.isSafeInteger(maxStderr) || maxStderr < 0) {
    throw new RangeError('Invalid stderr limit.');
  }
  return outputCollector({ maxStdout: maxStderr, messages, output: stderrOutput ?? (() => undefined) });
}

function checkExit(request: ProgramRequest, code: number | null, signal: NodeJS.Signals | null, stderr: string) {
  if (code === 0) return;
  // Preserve diagnostic stderr for crashes while returning only the configured refusal text for input errors.
  if (code === null || signal) throw new ProgramFailure(request.label + ' stopped with ' + (signal ?? 'no exit code') + '.', stderr, signal ? { signal } : {});
  if (request.refuses?.(stderr) ?? true) throw new ProgramRefusal('refused', request.messages.refused);
  throw new ProgramFailure(request.label + ' exited with code ' + code + '.', stderr, { exitCode: code });
}

export interface ProgramRun extends Promise<string> {
  /** Bounded stderr on rejection after launch. Read this after awaiting the original promise. */
  readonly stderr?: string;
}

/**
 * Default: Run an absolute executable with an empty PATH, a deadline, capped stdout, and POSIX process-group cleanup.
 * Set request.env.PATH to supply the child process's search path.
 */
export function runProgram(request: ProgramRequest): ProgramRun {
  let stderr: string | undefined;
  const execution = executeProgram(request, text => { stderr = text; });
  // Keep diagnostics on this invocation so a frozen, primitive or reused reason stays intact.
  return Object.defineProperty(execution, 'stderr', { get: () => stderr }) as ProgramRun;
}

async function executeProgram(request: ProgramRequest, failed: (stderr: string) => void): Promise<string> {
  request.signal.throwIfAborted();
  if (!Number.isSafeInteger(request.maxStdout) || request.maxStdout < 0) throw new RangeError('Invalid stdout limit.');
  // Node silently schedules out-of-range delays for one millisecond.
  if (!Number.isSafeInteger(request.timeout) || request.timeout < 1 || request.timeout > 2 ** 31 - 1) {
    throw new RangeError('Invalid process timeout.');
  }
  const diagnosticOutput = createDiagnosticOutput(request);
  const trace = startProcessTrace({ port: request.observability, label: 'helper' });
  let child: RunningChild;
  try {
    child = trace?.traceparent ? launch({ ...request, env: { ...request.env, TRACEPARENT: trace.traceparent } }) : launch(request);
  } catch (error) {
    trace?.finish({ started: false, code: null, signal: null, stoppedBy: 'self' });
    throw error;
  }
  return new Promise((resolve, reject) => {
    const output = outputCollector(request);
    const timers: NodeJS.Timeout[] = [];
    const later = (ms: number, work: () => void) => timers.push(setTimeout(work, ms));
    let stderr = Buffer.alloc(0);
    let stopped: { reason: unknown; owner: 'host' | 'timeout' } | undefined;
    let exited = false;
    let finished = false;

    function closePipes() {
      child.stdin?.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }

    function stop(reason: unknown, owner: 'host' | 'timeout' = 'host') {
      if (stopped || finished) return;
      stopped = { reason, owner };
      signalChild(child, 'SIGTERM');
      later(graceMs, () => signalChild(child, 'SIGKILL'));
      // Once the leader exits, inherited pipes must not keep a timed-out launch pending.
      if (exited) closePipes();
    }

    const abort = () => stop(request.signal.reason);
    function finish(code: number | null, signal: NodeJS.Signals | null) {
      if (finished) return;
      finished = true;
      trace?.finish({ started: child.pid !== undefined, code, signal, stderr: stderr.toString('utf8'),
        secrets: Object.values(request.env ?? {}), stoppedBy: stopOwner(child, stopped) });
      timers.forEach(clearTimeout);
      request.signal.removeEventListener('abort', abort);
      // Descendants may still be alive after the leader exits.
      // Closing all pipes does not imply the POSIX process group is empty.
      if (stopped || posix) signalChild(child, 'SIGKILL');
      if (stopped) {
        failed(stderr.toString('utf8'));
        reject(stopped.reason);
        return;
      }
      try {
        checkExit(request, code, signal, stderr.toString('utf8'));
        diagnosticOutput?.result();
        resolve(output.result());
      } catch (error) {
        failed(stderr.toString('utf8'));
        reject(error);
      }
    }

    function onExit() {
      exited = true;
      if (stopped) {
        closePipes();
      } else {
        // Bound pipe draining even when a descendant holds an inherited descriptor.
        later(drainMs, closePipes);
      }
    }

    observe({ child, stop, finish, onExit, push: chunk => {
      if (!stopped) output.push(chunk);
    }, diagnostic: chunk => {
      // Keep a copy of the tail without retaining the backing store of a large incoming chunk.
      stderr = Buffer.concat([stderr, chunk.subarray(-stderrBytes)]).subarray(-stderrBytes);
      if (!stopped) diagnosticOutput?.push(chunk);
    } });
    request.signal.addEventListener('abort', abort, { once: true });
    later(request.timeout, () => stop(new ProgramRefusal('timeout', request.messages.timeout), 'timeout'));
    notifyStarted(child, request, stop);
  });
}

function stopOwner(child: ChildProcess, stopped?: { owner: 'host' | 'timeout' }) {
  if (!stopped || child.pid === undefined) return 'self';
  return stopped.owner;
}

function observe({ child, stop, finish, onExit, push, diagnostic }: {
  child: RunningChild;
  stop(reason: unknown): void;
  finish(code: number | null, signal: NodeJS.Signals | null): void;
  onExit(): void;
  push(chunk: Buffer): void;
  diagnostic(chunk: Buffer): void;
}) {
  child.once('exit', onExit);
  child.once('close', finish);
  child.once('error', error => {
    stop(error);
    // Failed spawns have no leader to wait for.
    if (child.pid === undefined) finish(null, null);
  });
  child.stdout.on('data', (chunk: Buffer) => {
    try { push(chunk); }
    catch (error) { stop(error); }
  });
  child.stderr.on('data', (chunk: Buffer) => {
    try { diagnostic(chunk); }
    catch (error) { stop(error); }
  });
}

function notifyStarted(child: RunningChild, request: ProgramRequest, stop: (reason: unknown) => void) {
  try {
    // Register cleanup before invoking callbacks that may abort or throw.
    if (child.stdin) request.input?.(interactiveInput(child.stdin));
    if (child.pid !== undefined) request.started?.(child.pid);
  } catch (error) {
    stop(error);
  }
}
