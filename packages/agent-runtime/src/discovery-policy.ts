import { AsyncLocalStorage } from 'node:async_hooks';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

export type DiscoveryStage = 'version' | 'help' | 'auth' | 'models';

export interface NativeDiscoveryPolicy {
  admitAgent(input: { def: RuntimeAgentDef }): boolean;
  allowProbe(input: { def: RuntimeAgentDef; stage: DiscoveryStage }): boolean;
  missingVersion(input: { def: RuntimeAgentDef }): 'allow-invocable' | 'unavailable';
}

export interface DiscoveryScope {
  policy: NativeDiscoveryPolicy;
  def: RuntimeAgentDef;
  stage: DiscoveryStage;
  signal?: AbortSignal | undefined;
}

const discoveryScope = new AsyncLocalStorage<DiscoveryScope>();

export function inDiscoveryStage<T>(scope: DiscoveryScope, work: () => T): T {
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
