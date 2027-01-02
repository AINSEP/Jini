/** @file Which model a resumed session launches on. The host's record wins; without one, the CLI's own. */
import type { ModelDiscoveryContext, ModelDiscoveryDeps, RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { orFallback, recordFallback } from '@jini-ai/core/errors/idioms';

/** A model id from a file the CLI wrote, safe to pass back as one command-line argument. */
const RECORDED_MODEL = /^[A-Za-z0-9][\w.:/@[\]-]{0,199}$/;

export function recordedModel({ value }: { value: unknown }): string | undefined {
  return typeof value === 'string' && value !== 'default' && RECORDED_MODEL.test(value) ? value : undefined;
}

/** The model a resumed session must keep, unless the caller picks another. */
export function resumedPin({ context }: { context: ModelDiscoveryContext }): string | undefined {
  return context.resumeSessionId && !context.model ? context.resumedModelId : undefined;
}

function asNewLaunch({ resumeSessionId: _session, resumedModelId: _model, resumedModelWasDefault: _wasDefault, ...context }: ModelDiscoveryContext): ModelDiscoveryContext {
  return context;
}

/** What the host saved, or else what the CLI's own record says. */
async function startingModel({ def, context, deps }: LaunchScope, sessionId: string): Promise<string | undefined> {
  const saved = context.resumedModelId?.trim() || (context.resumedModelWasDefault ? 'default' : undefined);
  if (saved !== undefined) return saved;
  // A record that cannot be read names no model. The launch is then refused rather than guessed.
  return orFallback({ work: () => def.readSessionModel?.({ sessionId, env: context.env }), fallback: undefined, step: 'read the model of a saved session' }, {
    observe: ({ error }) => recordFallback({ port: deps.observability, wanted: 'session-model', used: 'none', reasonCode: 'SESSION_RECORD_UNREADABLE', error }),
  });
}

type LaunchScope = { def: Pick<RuntimeAgentDef, 'readSessionModel'>; context: ModelDiscoveryContext; deps: ModelDiscoveryDeps };

/** The context to resolve a launch in. `fresh` is set where an automatic choice may be made again. */
export async function resumedLaunchContext(scope: LaunchScope): Promise<{ context: ModelDiscoveryContext; fresh?: ModelDiscoveryContext }> {
  const { context } = scope;
  if (context.model || !context.resumeSessionId) return { context };
  const resumedModelId = await startingModel(scope, context.resumeSessionId);
  if (resumedModelId === undefined) return { context };
  // The CLI default is not a model to look up. It resolves as it does for a new session.
  if (resumedModelId === 'default') return { context: asNewLaunch(context) };
  return { context: { ...context, resumedModelId }, ...(context.resumedModelWasDefault ? { fresh: asNewLaunch(context) } : {}) };
}
