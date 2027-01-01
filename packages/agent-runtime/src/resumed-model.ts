/** @file Which model a resumed session launches on. The host's record wins; without one, the CLI's own. */
import type { ModelDiscoveryContext, RuntimeAgentDef } from '@jini-ai/core/contracts/agents';

/** A model id from a file the CLI wrote, safe to pass back as one command-line argument. */
const RECORDED_MODEL = /^[A-Za-z0-9][\w.:/@[\]-]{0,199}$/;

export function recordedModel({ value }: { value: unknown }): string | undefined {
  return typeof value === 'string' && value !== 'default' && RECORDED_MODEL.test(value) ? value : undefined;
}

function asNewLaunch({ resumeSessionId: _session, resumedModelId: _model, resumedModelWasDefault: _wasDefault, ...context }: ModelDiscoveryContext): ModelDiscoveryContext {
  return context;
}

/** The context to resolve a launch in. `fresh` is set where an automatic choice may be made again. */
export async function resumedLaunchContext({ def, context }: {
  def: Pick<RuntimeAgentDef, 'readSessionModel'>; context: ModelDiscoveryContext;
}): Promise<{ context: ModelDiscoveryContext; fresh?: ModelDiscoveryContext | undefined }> {
  const { resumeSessionId: sessionId, resumedModelWasDefault: wasDefault, env } = context;
  if (context.model || !sessionId) return { context };
  const saved = context.resumedModelId?.trim();
  // The CLI default is not a model to look up. It resolves as it does for a new session.
  if (saved === 'default' || (!saved && wasDefault)) return { context: asNewLaunch(context) };
  if (saved) return { context: { ...context, resumedModelId: saved }, fresh: wasDefault ? asNewLaunch(context) : undefined };
  const recorded = await def.readSessionModel?.({ sessionId, env });
  return { context: recorded === undefined ? context : { ...context, resumedModelId: recorded } };
}
