import { exponentialBackoffMs } from '@jini-ai/core/primitives';
import { bestEffort } from '@jini-ai/core/errors/idioms';
import { errorMessageOf } from '@jini-ai/core/primitives/errors';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives/logger';
import type { LaunchedChild } from './launch.js';

/** A launched helper whose exit promise resolves once the child is gone. */
export type HelperChild = Pick<LaunchedChild, 'exited' | 'stop'>;

export type HelperProcessState =
  | { readonly status: 'running' | 'restarting' | 'stopped' }
  | { readonly status: 'failed'; readonly message: string };

export type HelperProcessLoss =
  | { readonly kind: 'start'; readonly cause: unknown }
  | { readonly kind: 'exit'; readonly exit: Awaited<HelperChild['exited']> };

export interface HelperProcessSupervisorPorts<Child extends HelperChild> {
  /** Resolve with an owned child when it is ready. On rejection, clean up any partial launch. */
  readonly start: () => Child | Promise<Child>;
  /** Monotonic time in milliseconds. */
  readonly now: () => number;
  readonly scheduler: {
    /** Run the callback later and return a function that cancels it. */
    schedule(input: { delayMs: number; callback: () => void }): () => void;
  };
  readonly onLost?: (loss: HelperProcessLoss) => void | Promise<void>;
  readonly onRestarted?: (child: Child) => void | Promise<void>;
  /** Receives failures of the two callbacks above and of rejected restart and stop calls. Defaults to the console. */
  readonly logger?: Pick<Logger, 'warn'>;
}

export interface HelperProcessSupervisorOptions {
  readonly restartLimit?: number;
  readonly windowMs?: number;
  readonly initialDelayMs?: number;
}

export interface HelperProcessSupervisor {
  readonly state: HelperProcessState;
  /** Start or replace the child and reset the automatic restart budget. */
  restart(): Promise<void>;
  /** Cancel any retry and wait for the owned child, including an in-progress launch, to stop. */
  stop(): Promise<void>;
}

const MAX_DELAY_MS = 30_000;

function retryOptions(options: HelperProcessSupervisorOptions): Required<HelperProcessSupervisorOptions> {
  const { restartLimit = 3, windowMs = 60_000, initialDelayMs = 250 } = options;
  if (!Number.isSafeInteger(restartLimit) || restartLimit < 0) {
    throw new RangeError('Set restartLimit to a non-negative safe integer.');
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError('Set windowMs to a positive, finite duration in milliseconds.');
  }
  if (!(initialDelayMs >= 1 && initialDelayMs <= MAX_DELAY_MS)) {
    throw new RangeError(`Set initialDelayMs between 1 and ${MAX_DELAY_MS} milliseconds.`);
  }
  return { restartLimit, windowMs, initialDelayMs };
}

function notify<Value>({ hook, value, step, logger }: {
  hook: ((value: Value) => void | Promise<void>) | undefined; value: Value; step: string; logger: Pick<Logger, 'warn'>;
}): void {
  // Observers can report asynchronously. Their failures cannot interrupt child or timer cleanup.
  void bestEffort({ work: () => hook?.(value), step, logger });
}

class HelperSupervisor<Child extends HelperChild> implements HelperProcessSupervisor {
  private current: HelperProcessState = { status: 'stopped' };
  private generation = 0;
  private child: Child | undefined;
  private cancelRetry: (() => void) | undefined;
  private attempts: number[] = [];
  private pending = Promise.resolve();
  private readonly logger: Pick<Logger, 'warn'>;

  constructor(
    private readonly ports: HelperProcessSupervisorPorts<Child>,
    private readonly options: Required<HelperProcessSupervisorOptions>,
  ) {
    this.logger = ports.logger ?? createConsoleLogger({ prefix: '' });
  }

  get state(): HelperProcessState { return this.current; }

  restart(): Promise<void> {
    const generation = this.transition('restarting');
    this.attempts = [];
    return this.enqueue(async () => {
      if (await this.stopChild(generation)) await this.launch(generation);
    });
  }

  stop(): Promise<void> {
    const generation = this.transition('stopped');
    return this.enqueue(async () => { await this.stopChild(generation); });
  }

  private transition(status: 'restarting' | 'stopped'): number {
    this.generation += 1;
    const generation = this.generation;
    this.current = { status };
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    return generation;
  }

  private enqueue(action: () => Promise<void>): Promise<void> {
    const operation = this.pending.then(action);
    // A later stop or restart can retry cleanup after an adapter failure.
    // The failure is logged here because an automatic retry has no caller to receive it.
    this.pending = bestEffort({ work: () => operation, step: 'helper process operation', logger: this.logger });
    return operation;
  }

  private async stopChild(generation: number): Promise<boolean> {
    const { child } = this;
    if (!child) return generation === this.generation;
    try {
      await child.stop();
      await child.exited;
    } catch (cause) {
      const message = 'The helper process could not be stopped. Check the process and retry Stop.';
      if (generation === this.generation) this.current = { status: 'failed', message };
      throw new Error(message, { cause });
    }
    this.child = undefined;
    return generation === this.generation;
  }

  private async launch(generation: number): Promise<void> {
    if (generation !== this.generation) return;
    let child: Child;
    try {
      child = await this.ports.start();
    } catch (cause) {
      this.lost(generation, { kind: 'start', cause });
      return;
    }
    // Retain a late child so the queued stop or replacement can dispose of it.
    this.child = child;
    void child.exited.then(exit => this.childExited(generation, child, exit));
    if (generation !== this.generation) return;
    this.current = { status: 'running' };
    notify({ hook: this.ports.onRestarted, value: child, step: 'helper restart observer', logger: this.logger });
  }

  private childExited(generation: number, child: Child, exit: Awaited<HelperChild['exited']>): void {
    if (generation !== this.generation || this.child !== child) return;
    this.child = undefined;
    this.lost(generation, { kind: 'exit', exit });
  }

  private lost(generation: number, loss: HelperProcessLoss): void {
    if (generation !== this.generation) return;
    const { windowMs, restartLimit, initialDelayMs } = this.options;
    const cutoff = this.ports.now() - windowMs;
    this.attempts = this.attempts.filter(time => time > cutoff);
    if (this.attempts.length >= restartLimit) {
      const problem = loss.kind === 'start' ? 'could not start' : 'stopped';
      this.current = { status: 'failed',
        message: `The helper process ${problem} after reaching its limit of ${restartLimit} automatic restarts within ${windowMs} ms. Check the helper and select Restart to try again.` };
    } else {
      this.current = { status: 'restarting' };
      this.scheduleRetry(generation, exponentialBackoffMs({ baseMs: initialDelayMs, step: this.attempts.length }, { maxMs: MAX_DELAY_MS }));
    }
    notify({ hook: this.ports.onLost, value: loss, step: 'helper loss observer', logger: this.logger });
  }

  private scheduleRetry(generation: number, delayMs: number): void {
    try {
      this.cancelRetry = this.ports.scheduler.schedule({ delayMs, callback: () => this.retry(generation) });
    } catch (cause) {
      this.current = { status: 'failed',
        message: `The helper process stopped and its restart could not be scheduled (${errorMessageOf({ error: cause })}). Select Restart to try again.` };
    }
  }

  private retry(generation: number): void {
    if (generation !== this.generation) return;
    this.cancelRetry = undefined;
    this.attempts.push(this.ports.now());
    void this.enqueue(() => this.launch(generation));
  }
}

/** Create a stopped supervisor for one caller-owned helper process. */
export function createHelperProcessSupervisor<Child extends HelperChild>(
  ports: HelperProcessSupervisorPorts<Child>, options: HelperProcessSupervisorOptions = {},
): HelperProcessSupervisor {
  return new HelperSupervisor(ports, retryOptions(options));
}
