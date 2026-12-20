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

export function inDiscoveryStage<T>(scope: DiscoveryScope | undefined, work: () => T): T {
  return discoveryScope.run(scope, work);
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
