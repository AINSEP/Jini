import { debuglog } from 'node:util';
import { verifiedOfferPolicy } from '@jini-ai/core/contracts/agents';
import { afterSettled } from '@jini-ai/core/errors/idioms';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { AgentExecutorRunInput, CreateAgentExecutorOptions } from './contracts.js';

type ExecutorScope = Pick<CreateAgentExecutorOptions, 'agentRuntime' | 'lifecycle'>;
interface AdmittedLaunch {
  input: AgentExecutorRunInput & { selectionSource?: 'discovery' };
  def: RuntimeAgentDef;
  spawnEnv: NodeJS.ProcessEnv;
  launch: { launchPath: string };
}

const debug = debuglog('jini-model-recovery');

type Evidence = {
  missing?: boolean;
  activity?: boolean;
  cancelRequested: boolean;
  toolCallSeen: boolean;
  userVisibleOutputSeen: boolean;
};
export type ModelRecovery = (signals: Evidence) => Promise<boolean>;

export function recordRejection(signals: Evidence, payload: unknown, { model, agentId }: { model?: string | undefined; agentId?: string | undefined }) {
  if (!payload || !model) return false;
  const { error } = payload as { error?: { details?: { kind?: string; model?: string; beforePrompt?: boolean } } };
  if (!error?.details?.kind || error.details.kind !== verifiedOfferPolicy(agentId)?.missingKind || error.details.model !== model) return false;
  signals.missing = true;
  if (!error.details.beforePrompt) signals.activity = true;
  return true;
}

async function refresh(scope: ExecutorScope, launch: AdmittedLaunch, model: string) {
  const { input, def, spawnEnv } = launch;
  const context = { executable: launch.launch.launchPath, cwd: input.cwd, env: spawnEnv, ...verifiedOfferPolicy(def.id)?.rejection(model),
    ...(input.settingSources ? { settingSources: input.settingSources } : {}),
    ...(input.settings ? { settings: input.settings } : {}) };
  try {
    const next = await scope.agentRuntime.models.resolveForLaunch({ def, context });
    const selected = next.catalog.models.find(row => row.id === next.model);
    if (next.model !== model && selected?.pricing === 'free' && next.catalog.freshness === 'fresh') return next.model;
  } catch (error) {
    // The resolver refuses to offer a replacement when the new catalog has no verified free row.
    debug('Model recovery stopped on a rejection of type %s', typeof error);
  }
  return undefined;
}

function safeToRepeat(signals: Evidence) {
  return !signals.activity && !signals.toolCallSeen && !signals.userVisibleOutputSeen;
}

// Re-enter normal launch admission only after the old process, listeners and
// staged resources are gone. The replacement is a concrete pin, bounding retries.
export function modelRecovery(scope: ExecutorScope, launch: AdmittedLaunch, repeat: (model: string) => Promise<void>): ModelRecovery | undefined {
  const { input: { runId, model, selectionSource }, def } = launch;
  const policy = verifiedOfferPolicy(def.id);
  if (!policy || !model) return undefined;
  return async signals => {
    if (!signals.missing || signals.cancelRequested) return false;
    const next = await refresh(scope, launch, model);
    if (signals.cancelRequested) return false;
    const automatic = selectionSource === 'discovery' && safeToRepeat(signals);
    if (automatic && next) {
      try { await repeat(next); return true; }
      catch (error) {
        debug('Model recovery stopped on a rejection of type %s', typeof error);
        return false;
      }
    }
    const message = policy.unavailable(model, automatic);
    await afterSettled({ promise: scope.lifecycle.emit({ runId, input: { event: 'error',
      data: { message, error: { code: 'AGENT_MODEL_UNRESOLVED', message, retryable: false } } } }) });
    return false;
  };
}

/** Both transports release output before admitting a replacement. Keep listening for
 * cancellation until admission settles, including when the resolver rejects. */
export async function recoverOnClose(signals: Evidence, recovery: ModelRecovery | undefined,
  output: { release(): Promise<void> }, unsubscribe: () => void): Promise<boolean> {
  try {
    if (!signals.missing || !recovery) return false;
    await output.release();
    return await recovery(signals);
  } finally {
    unsubscribe();
  }
}
