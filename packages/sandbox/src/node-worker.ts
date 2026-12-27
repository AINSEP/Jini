/**
 * CPU-bound synchronous work cannot be pre-empted by a Promise.race timer on that same
 * thread. A fresh worker lets the parent terminate runaway work and apply V8 heap limits
 * without wedging or exhausting the main server. Node workers avoid a native sandbox
 * build dependency and the known escape vulnerabilities of vm2.
 */
import { Worker } from "node:worker_threads";
import type { ResourceLimits, WorkerOptions } from "node:worker_threads";
import { isAbsolute } from "node:path";

function reportWorkerTerminationFailure(error: unknown): void {
  const kind = error instanceof Error ? "error" : "non-error rejection";
  process.emitWarning(`Worker termination failed (${kind})`);
}

export type WorkerSubscription =
  | { event: "message"; listener: (input: { message: unknown }) => void }
  | { event: "error"; listener: (input: { error: Error }) => void }
  | { event: "exit"; listener: (input: { code: number }) => void };

export interface WorkerHandle {
  once(input: WorkerSubscription): void;
  terminate(): Promise<number>;
}
export interface WorkerFactory {
  spawn<TPayload>(input: { workerEntry: string | URL; payload: TPayload; resourceLimits: ResourceLimits }): WorkerHandle;
}
/** Scheduling must defer run until after schedule returns; the returned function cancels it. */
export interface WorkerScheduler {
  schedule(input: { delayMs: number; run: () => void }): () => void;
}
/** Shared admission policy. A lease is held until the worker exits or termination completes. */
export interface WorkerCapacity {
  acquire(input: Record<string, never>, options?: Record<string, never>): () => void;
}

/** Admission policy whose callers may wait for a slot; acquire still refuses immediately. */
export interface QueuedWorkerCapacity extends WorkerCapacity {
  acquireWhenFree(input: Record<string, never>, options?: { signal?: AbortSignal }): Promise<() => void>;
}

/** Capacity exhaustion is a controlled refusal, allowing hosts to render their fallback. */
export class WorkerCapacityError extends Error {
  constructor(_required: Record<string, never> = {}, optional: { message?: string } = {}) {
    super(optional.message ?? "Worker capacity is busy; retry shortly");
    this.name = "WorkerCapacityError";
  }
}

/**
 * Bound active disposable workers without queuing caller payloads or keeping idle workers alive.
 * @param required Positive maximum number of active workers shared by callers.
 * @returns Admission port with idempotent lease release; acquire throws WorkerCapacityError at the cap.
 * @throws RangeError for an invalid maximum.
 * @complexity O(1) time and state per acquisition/release; no waiting queue.
 */
export function createWorkerCapacity({ maxConcurrent }: { maxConcurrent: number }, _options = {}): WorkerCapacity {
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) throw new RangeError("maxConcurrent must be a positive safe integer");
  let active = 0;
  return {
    acquire() {
      if (active >= maxConcurrent) throw new WorkerCapacityError();
      active++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active--;
      };
    },
  };
}

/** The caller gave up before a worker started; distinct from a full queue, so hosts need no fallback. */
export class WorkerCapacityCancelledError extends Error {
  constructor(_required: Record<string, never> = {}, optional: { cause?: unknown } = {}) {
    super("Worker request was cancelled while waiting for worker capacity", { cause: optional.cause });
    this.name = "WorkerCapacityCancelledError";
  }
}

/**
 * Bound active disposable workers, letting a bounded number of extra callers wait in first-in order.
 * Waiting retains the caller's payload, hence the required queue bound.
 * @param required Positive maximum of active workers and of waiting callers.
 * @returns Admission port: acquireWhenFree waits for a slot; acquire never waits.
 * @throws RangeError for an invalid bound. acquireWhenFree rejects with WorkerCapacityError when the
 * queue is full and WorkerCapacityCancelledError when its signal aborts before admission.
 * @complexity O(1) per acquisition, release and cancellation; O(maxQueued) state.
 */
export function createQueuedWorkerCapacity(
  { maxConcurrent, maxQueued }: { maxConcurrent: number; maxQueued: number },
  _options = {},
): QueuedWorkerCapacity {
  const slots = createWorkerCapacity({ maxConcurrent });
  if (!Number.isSafeInteger(maxQueued) || maxQueued < 1) throw new RangeError("maxQueued must be a positive safe integer");
  // A Set iterates in insertion order and removes an aborted waiter without a scan.
  const waiting = new Set<() => void>();

  function lease(release: () => void): () => void {
    let released = false;
    return () => {
      // A second call must not free the slot or admit a second waiter.
      if (released) return;
      released = true;
      release();
      const [next] = waiting;
      next?.();
    };
  }

  return {
    // No waiter can be overtaken here: a release admits the next one before returning.
    acquire: () => lease(slots.acquire({})),
    acquireWhenFree(_input, { signal } = {}) {
      return new Promise<() => void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new WorkerCapacityCancelledError({}, { cause: signal.reason }));
          return;
        }
        try {
          resolve(lease(slots.acquire({})));
          return;
        } catch (error) {
          // Busy is the only refusal the fixed-capacity port has; fall through to the queue.
          if (!(error instanceof WorkerCapacityError)) { reject(error); return; }
        }
        if (waiting.size >= maxQueued) {
          reject(new WorkerCapacityError({}, { message: `Worker capacity queue is full (${maxQueued} waiting); retry shortly` }));
          return;
        }
        function admit(): void {
          waiting.delete(admit);
          signal?.removeEventListener("abort", cancel);
          resolve(lease(slots.acquire({})));
        }
        function cancel(): void {
          waiting.delete(admit);
          reject(new WorkerCapacityCancelledError({}, { cause: signal?.reason }));
        }
        waiting.add(admit);
        signal?.addEventListener("abort", cancel, { once: true });
      });
    },
  };
}

export interface WorkerSandboxRequired<TPayload> {
  workerEntry: string | URL;
  input: TPayload;
  errorLabel: string;
  defaultTimeoutMs: number;
  defaultResourceLimits: ResourceLimits;
  workerFactory: WorkerFactory;
  scheduler: WorkerScheduler;
  /** Host-owned shared limit; omitted for hosts retaining their existing admission policy. */
  capacity?: WorkerCapacity;
}
export interface WorkerSandboxOptions {
  timeoutMs?: number;
  resourceLimits?: ResourceLimits;
  /** Cancels the wait for a queued capacity slot; a started worker is bounded by timeoutMs instead. */
  signal?: AbortSignal;
}
export type SandboxRenderResult = { ok: true; html: string } | { ok: false; error: string };

/**
 * Strictly parse a host-supplied timeout value, falling back on malformed or out-of-range values.
 * @param required Raw configuration and explicit default/maximum budgets in milliseconds.
 * @returns Valid positive integer timeout; no environment is read.
 * @complexity O(n) for n characters in rawValue.
 */
// Do not use parseInt: "5e3" becomes 5 milliseconds and "60000ms" silently becomes
// 60000. A malformed configuration must fall back, never masquerade as a deliberate budget.
export function resolveDefaultTimeoutMs({ rawValue, defaultTimeoutMs, maxTimeoutMs }: {
  rawValue: string | undefined;
  defaultTimeoutMs: number;
  maxTimeoutMs: number;
}, _optional: Record<string, never> = {}): number {
  if (rawValue === undefined || !/^\d+$/.test(rawValue.trim())) return defaultTimeoutMs;
  const parsed = Number(rawValue.trim());
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > maxTimeoutMs) return defaultTimeoutMs;
  return parsed;
}

/**
 * Run structured-cloneable payloads in a fresh bounded worker using a caller-owned result codec.
 * @param required Entry, payload, budgets and worker/timer/decoder ports.
 * @param options Per-invocation timeout and resource limits.
 * A queued capacity is waited on before the worker spawns, so the timeout excludes queueing.
 * @returns Decoded first reply; rejects on capacity exhaustion, cancelled wait, timeout, error, exit-without-reply or codec failure.
 * @throws RangeError (as a rejected promise) for an invalid timeout.
 * @complexity O(1) harness work, excluding structured clone, worker execution and decoding.
 */
export function runInWorkerSandbox<TPayload, TResult>(
  required: WorkerSandboxRequired<TPayload> & { decodeResult: (input: { message: unknown }) => TResult },
  options: WorkerSandboxOptions = {},
): Promise<TResult> {
  const timeoutMs = options.timeoutMs ?? required.defaultTimeoutMs;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) {
    return Promise.reject(new RangeError("timeoutMs must be a positive integer within the Node timer range"));
  }
  const { capacity } = required;
  if (capacity && isQueued(capacity)) return runWhenFree({ ...required, capacity, timeoutMs }, options);
  return new Promise<TResult>((resolve, reject) => {
    const release = capacity?.acquire({});
    runAdmittedWorker({ ...required, timeoutMs, release, resolve, reject }, options);
  });
}

function isQueued(capacity: WorkerCapacity): capacity is QueuedWorkerCapacity {
  return "acquireWhenFree" in capacity;
}

async function runWhenFree<TPayload, TResult>(
  required: WorkerSandboxRequired<TPayload> & { capacity: QueuedWorkerCapacity; timeoutMs: number; decodeResult: (input: { message: unknown }) => TResult },
  options: WorkerSandboxOptions,
): Promise<TResult> {
  const { signal } = options;
  const release = await required.capacity.acquireWhenFree({}, signal ? { signal } : {});
  // An abort can land after the slot is granted but before this continuation runs.
  if (signal?.aborted) {
    release();
    throw new WorkerCapacityCancelledError({}, { cause: signal.reason });
  }
  return new Promise<TResult>((resolve, reject) => {
    runAdmittedWorker({ ...required, release, resolve, reject }, options);
  });
}

/** Owns one admitted worker: settles once, and returns the lease only when the worker is gone. */
function runAdmittedWorker<TPayload, TResult>(
  required: WorkerSandboxRequired<TPayload> & {
    decodeResult: (input: { message: unknown }) => TResult;
    timeoutMs: number;
    release: (() => void) | undefined;
    resolve: (result: TResult) => void;
    reject: (error: unknown) => void;
  },
  options: WorkerSandboxOptions,
): void {
  const { timeoutMs, release, resolve, reject } = required;
  let worker: WorkerHandle;
  try {
    worker = required.workerFactory.spawn({ workerEntry: required.workerEntry, payload: required.input, resourceLimits: options.resourceLimits ?? required.defaultResourceLimits });
  } catch (error) {
    release?.();
    reject(error);
    return;
  }
  let settled = false;
  let cancelTimer: (() => void) | undefined;
  function terminate(): void {
    // Teardown must never create a second rejection after the result has already settled.
    // A reply/timeout is not proof the native worker is gone. Retain its slot until teardown
    // completes or an exit arrives; failed termination must not admit more live workers.
    try { void worker.terminate().then(release, reportWorkerTerminationFailure); }
    catch (error) { reportWorkerTerminationFailure(error); }
  }
  function finish(run: () => void): void {
    if (settled) return;
    settled = true; cancelTimer?.();
    try { run(); } catch (error) { reject(error); }
    terminate();
  }
  try {
    worker.once({ event: "message", listener: ({ message }) => finish(() => resolve(required.decodeResult({ message }))) });
    worker.once({ event: "error", listener: ({ error }) => finish(() => reject(error)) });
    worker.once({ event: "exit", listener: ({ code }) => {
      release?.();
      finish(() => reject(new Error(`${required.errorLabel} worker exited with code ${code}`)));
    } });
    cancelTimer = required.scheduler.schedule({ delayMs: timeoutMs, run: () => finish(() => reject(new Error(`${required.errorLabel} exceeded ${timeoutMs}ms timeout`))) });
  } catch (error) { finish(() => reject(error)); }
}

/**
 * Render-protocol convenience adapter; payloads are generic and host context types stay outside.
 * @param required Worker harness ports/settings and a structured-cloneable application payload.
 * @param options Per-render budgets.
 * @returns HTML from the existing {ok, html/error} wire shape.
 * @complexity O(1) protocol validation plus worker harness work.
 */
export function renderInWorkerSandbox<TPayload>(required: WorkerSandboxRequired<TPayload>, options: WorkerSandboxOptions = {}): Promise<string> {
  return runInWorkerSandbox({
    ...required, errorLabel: `${required.errorLabel} render`,
    decodeResult: ({ message }) => {
      if (message === null || typeof message !== "object") throw new Error("invalid worker render reply");
      const reply = message as Partial<SandboxRenderResult>;
      if (reply.ok === true && "html" in reply && typeof reply.html === "string") return reply.html;
      if (reply.ok === false && "error" in reply && typeof reply.error === "string") throw new Error(reply.error);
      throw new Error("invalid worker render reply");
    },
  }, options);
}

export interface NodeWorkerFactoryOptions {
  /** Explicit CommonJS registration module path for TypeScript entries (e.g. tsx/cjs/api). */
  typescriptBootstrap?: { registerModulePath: string };
  /** Native creation effect port; this factory still owns bootstrap, environment and budgets. */
  createWorker?: (input: { entry: string | URL; options: WorkerOptions }, optional?: Record<string, never>) => Worker;
}

/**
 * Native Node worker factory. TypeScript bootstrap configuration is explicit and host-owned.
 * Worker stdin is disabled and output is drained without forwarding to parent stdio;
 * results and controlled failures travel over the message/error ports instead.
 * @param required Environment copied to each worker; nothing reads the parent environment.
 * @param options Optional native creation port and TypeScript registration module; its eval entry suppresses V8 coverage.
 * @returns WorkerFactory for caller-owned JS/TS entry paths, with no package-relative lookup.
 * @complexity O(e) environment copying for e variables, excluding native worker startup.
 */
export function createNodeWorkerFactory({ env }: { env: NodeJS.ProcessEnv }, options: NodeWorkerFactoryOptions = {}): WorkerFactory {
  return {
    spawn({ workerEntry, payload, resourceLimits }) {
      const workerEnv = { ...env };
      const workerOptions: WorkerOptions = {
        workerData: payload, resourceLimits, env: workerEnv, execArgv: [],
        stdin: false, stdout: true, stderr: true,
      };
      let entry = workerEntry;
      // A CommonJS-typed TS entry bypasses --import loader hooks for its first file and
      // can fail with "Cannot use import statement outside a module" despite the flag.
      // Register inside an eval CommonJS bootstrap before requiring the absolute TS path,
      // so that first file travels through an already registered tsx require hook.
      if (options.typescriptBootstrap !== undefined) {
        if (typeof workerEntry !== "string" || !isAbsolute(workerEntry)) throw new TypeError("TypeScript bootstrap requires an absolute filesystem entry path");
        // Eval/tsx loads a CJS image of files the parent covers as ESM. Merging both V8
        // profiles concatenates function tables and can clobber parent line hits with the
        // worker copy, corrupting coverage. Suppress only this TS worker profile; compiled
        // ESM workers retain coverage because their module image matches the parent.
        // Worker-only entries consequently need their own verification; no scratch profile
        // directory is created merely to leave cleanup behind.
        delete workerEnv.NODE_V8_COVERAGE;
        entry = `require(${JSON.stringify(options.typescriptBootstrap.registerModulePath)}).register();\nrequire(${JSON.stringify(workerEntry)});\n`;
        workerOptions.eval = true;
      }
      const worker = options.createWorker ? options.createWorker({ entry, options: workerOptions }, {}) : new Worker(entry, workerOptions);
      // Explicit output streams avoid Node's automatic forwarding to detached parent
      // streams. Drain them so worker logging cannot block a render or grow a buffer.
      worker.stdout.resume();
      worker.stderr.resume();
      return {
        once(input) {
          if (input.event === "message") worker.once("message", (message) => input.listener({ message }));
          else if (input.event === "error") worker.once("error", (error) => input.listener({ error }));
          else worker.once("exit", (code) => input.listener({ code }));
        },
        terminate: () => worker.terminate(),
      };
    },
  };
}

/**
 * Create the Node timeout adapter; construction has no timer effects.
 * @param required Empty required arguments object.
 * @returns WorkerScheduler using native timers.
 * @complexity O(1) per schedule/cancel.
 */
export function createNodeWorkerScheduler(_required: Record<string, never>, _optional: Record<string, never> = {}): WorkerScheduler {
  return { schedule: ({ delayMs, run }) => { const timer = setTimeout(run, delayMs); return () => clearTimeout(timer); } };
}
