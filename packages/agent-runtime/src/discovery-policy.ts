import { readTrackerValue } from '@jini-ai/core/errors/idioms';
import { readProcessEnvironment, startProcessTrace } from '@jini-ai/platform/process';
import { probeStops } from './probe-tree.js';
import type { DetectedAgent } from './types.js';
import type { ChildProcess } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export type DiscoveryStage = 'version' | 'help' | 'auth' | 'models';

export type DiscoveryProcessEvent = {
  readonly def: RuntimeAgentDef;
  readonly stage: DiscoveryStage;
  readonly pid: number | undefined;
} & (
  | { readonly kind: 'spawn' }
  | { readonly kind: 'close'; readonly code: number | null; readonly signal: NodeJS.Signals | null }
);

export interface NativeDiscoveryPolicy {
  /** Observe actual child lifecycle events, including close after abort. Cache hits do not spawn. */
  observeProcess?(event: DiscoveryProcessEvent): void;
  admitAgent(input: { def: RuntimeAgentDef }): boolean;
  allowProbe(input: { def: RuntimeAgentDef; stage: DiscoveryStage }): boolean;
  missingVersion(input: { def: RuntimeAgentDef }): 'allow-invocable' | 'unavailable';
}

export interface DiscoveryScope {
  policy: NativeDiscoveryPolicy;
  def: RuntimeAgentDef;
  stage: DiscoveryStage;
  signal?: AbortSignal | undefined;
  cwd?: string | undefined;
}

const discoveryScope = new AsyncLocalStorage<DiscoveryScope | undefined>();

type ProbeRecorder = Parameters<typeof startProcessTrace>[0]['port'];
export const probeRecorder: AsyncLocalStorage<ProbeRecorder> = new AsyncLocalStorage();

/** Single-use probes share the scheduler, never the submitting host's environment. */
export function launchProbe<T extends ChildProcess | { child: ChildProcess }>(
  env: NodeJS.ProcessEnv | undefined, launch: (environment: NodeJS.ProcessEnv | undefined) => T,
): T {
  const trace = startProcessTrace({ port: probeRecorder.getStore(), label: 'helper' });
  if (!trace) return launch(env);
  let result: T;
  try {
    result = launch(trace.traceparent ? { ...(env ?? readProcessEnvironment()), TRACEPARENT: trace.traceparent } : env);
  } catch (error) {
    trace.finish({ started: false, code: null, signal: null, stoppedBy: 'self' });
    throw error;
  }
  watchProbe(result, trace, env);
  return result;
}

function watchProbe(result: ChildProcess | { child: ChildProcess }, trace: NonNullable<ReturnType<typeof startProcessTrace>>,
  env: NodeJS.ProcessEnv | undefined) {
  const child = 'child' in result ? result.child : result;
  if (!child?.once) return;
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk).slice(-8192)).slice(-8192); });
  child.once('close', (code, signal) => {
    const stoppedBy = probeStops.get(child) ?? (child.killed ? 'host' : 'self');
    const diagnostics = readTrackerValue({ read: () => ({ stderr, secrets: Object.values(env ?? readProcessEnvironment()) }) });
    trace.finish({ started: child.pid !== undefined, code, signal, stoppedBy, ...diagnostics });
  });
}

export function inDiscoveryStage<T>(scope: DiscoveryScope | undefined, work: () => T): T {
  return discoveryScope.run(scope, work);
}

export async function runDiscoveryStage<T>(
  stage: DiscoveryStage,
  def: RuntimeAgentDef,
  { discoveryPolicy: policy, signal, context }: {
    discoveryPolicy?: NativeDiscoveryPolicy;
    signal?: AbortSignal | undefined;
    context?: { cwd: string } | undefined;
  },
  work: () => Promise<T>,
): Promise<T | undefined> {
  // Unscoped discovery keeps its existing probe environment and cache behavior.
  if (!policy) return work();
  signal?.throwIfAborted();
  // Check before scheduling work so a denied stage cannot spawn.
  if (!policy.allowProbe({ def, stage })) return undefined;
  const result = await inDiscoveryStage({ policy, def, stage, signal, cwd: context?.cwd }, work);
  signal?.throwIfAborted();
  return result;
}

export function activeDiscoveryStage(): DiscoveryScope | undefined {
  return discoveryScope.getStore();
}

export function discoverySignal(signal?: AbortSignal): AbortSignal | undefined {
  const scan = activeDiscoveryStage()?.signal;
  return scan && signal ? AbortSignal.any([scan, signal]) : scan ?? signal;
}

export class DiscoveryProbeDenied extends Error {}

export function observeDiscoveryProcess(child: ChildProcess | undefined, scope = activeDiscoveryStage()): Promise<void> | undefined {
  const observe = scope?.policy.observeProcess;
  if (!scope || !observe || !child) return undefined;
  const base = () => ({ def: scope.def, stage: scope.stage, pid: child.pid });
  const emit = (event: DiscoveryProcessEvent) => {
    // Host diagnostics must not interfere with child cleanup or the result.
    try { void Promise.resolve(observe(event)).catch(() => {}); }
    catch { /* Keep observing the child. */ }
  };
  child.once('spawn', () => emit({ ...base(), kind: 'spawn' }));
  return new Promise(resolve => child.once('close', (code, signal) => {
    emit({ ...base(), kind: 'close', code, signal });
    resolve();
  }));
}

/** Cancellation detaches this observer; a coalesced probe still serves other callers and the cache. */
export async function observeDetection<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  // Observe the pending work even if the signal was aborted while constructing the jobs.
  if (signal.aborted) return Promise.race([Promise.reject(signal.reason), pending]);
  let abort!: () => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([pending, stopped]); }
  finally { signal.removeEventListener('abort', abort); }
}

export async function* completedDetections(jobs: Promise<DetectedAgent>[], signal?: AbortSignal): AsyncGenerator<DetectedAgent> {
  const tagged = jobs.map((job, index) => job.then(agent => ({ index, agent })));
  const pending = new Set(tagged.keys());
  while (pending.size > 0) {
    const { index, agent } = await observeDetection(Promise.race(tagged.filter((_, i) => pending.has(i))), signal);
    signal?.throwIfAborted();
    pending.delete(index);
    yield agent;
  }
}
