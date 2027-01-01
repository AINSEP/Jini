import { isOpenCodeAgent, OPENCODE_NO_FREE_MODEL } from '@jini-ai/core/contracts/agents';
import { afterSettled } from '@jini-ai/core/errors/idioms';
import type { AdmittedLaunch, ExecutorScope } from './launch.js';

type Evidence = {
  missing?: boolean;
  activity?: boolean;
  cancelRequested: boolean;
  toolCallSeen: boolean;
  userVisibleOutputSeen: boolean;
};
export type ModelRecovery = (signals: Evidence) => Promise<boolean>;

export function recordRejection(signals: Evidence, payload: unknown, model?: string) {
  if (!payload || !model) return false;
  const { error } = payload as { error?: { details?: { kind?: string; model?: string; beforePrompt?: boolean } } };
  if (error?.details?.kind !== 'opencode_missing_model' || error.details.model !== model) return false;
  signals.missing = true;
  if (!error.details.beforePrompt) signals.activity = true;
  return true;
}

async function refresh(scope: ExecutorScope, launch: AdmittedLaunch, model: string) {
  const { input, def, spawnEnv } = launch;
  const context = { executable: launch.launch.launchPath, cwd: input.cwd, env: spawnEnv, rejectedOpenCodeModel: model,
    ...(input.settingSources ? { settingSources: input.settingSources } : {}),
    ...(input.settings ? { settings: input.settings } : {}) };
  try {
    const next = await scope.agentRuntime.models.resolveForLaunch({ def, context });
    const selected = next.catalog.models.find(row => row.id === next.model);
    if (next.model !== model && selected?.pricing === 'free' && next.catalog.freshness === 'fresh') return next.model;
  } catch {
    // The resolver refuses to offer a replacement when the new catalog has no verified free row.
    return undefined;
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
  if (!isOpenCodeAgent(def.id) || !model) return undefined;
  return async signals => {
    if (!signals.missing || signals.cancelRequested) return false;
    const next = await refresh(scope, launch, model);
    if (signals.cancelRequested) return false;
    const automatic = selectionSource === 'discovery' && safeToRepeat(signals);
    if (automatic && next) {
      try { await repeat(next); return true; }
      catch { return false; }
    }
    const guidance = automatic ? OPENCODE_NO_FREE_MODEL : 'Choose another model.';
    const message = 'OpenCode model ' + model + ' is no longer available. ' + guidance;
    await afterSettled({ promise: scope.lifecycle.emit({ runId, input: { event: 'error',
      data: { message, error: { code: 'AGENT_MODEL_UNRESOLVED', message, retryable: false } } } }) });
    return false;
  };
}
