import { ResumedModelUnknownError, RuntimeSelectionError, type LaunchModelDefaults, verifiedOfferPolicy, type ModelCatalogSnapshot, type ModelDiscoveryContext, type RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { timeStartupWork } from '@jini-ai/core/contracts/runtime';
import { errorMessageOf } from '@jini-ai/core/primitives';
import type { AgentExecutorRunInput } from './contracts.js';
import type { ConfirmedAgentLaunchResolution } from './launch-admission.js';
import type { ExecutorScope } from './launch.js';

function named(id: string | undefined): string | undefined {
  return id?.trim() && id !== 'default' ? id : undefined;
}

/** What a resumed session ran on. An agent with a launch policy settles its own in `prepareLaunchModel`. */
function savedModel({ agentId, resumeSessionId, resumedModelId }: AgentExecutorRunInput): string | undefined {
  return resumeSessionId && !verifiedOfferPolicy(agentId) ? named(resumedModelId?.trim()) : undefined;
}

/** The model to prepare the launch environment for, before it is checked. */
export function expectedModel(input: AgentExecutorRunInput): string | undefined {
  return named(input.model) ?? savedModel(input) ?? input.model;
}

/** Model discovery consumes the exact spawn environment and caller-supplied settings. */
function launchModelContext({ input, launch, spawnEnv }: { input: AgentExecutorRunInput; launch: ConfirmedAgentLaunchResolution; spawnEnv: NodeJS.ProcessEnv },
  _optional: Record<string, never> = {},
): ModelDiscoveryContext {
  const model = named(input.model);
  return {
    executable: launch.launchPath, cwd: input.cwd, env: spawnEnv,
    ...(model ? { model } : {}),
    ...resumedModelContext(input),
    ...(input.resumeSessionId ? { resumeSessionId: input.resumeSessionId } : {}),
    ...(input.settingSources ? { settingSources: input.settingSources } : {}),
    ...(input.settings ? { settings: input.settings } : {}),
  };
}

function resumedModelContext({ agentId, resumeSessionId, resumedModelId, resumedModelWasDefault }: AgentExecutorRunInput): Pick<ModelDiscoveryContext, 'resumedModelId' | 'resumedModelWasDefault'> {
  if (!resumeSessionId) return {};
  // A verified-offer agent chooses its own default, so only an id it once chose is passed on.
  if (verifiedOfferPolicy(agentId) && !(resumedModelId && resumedModelWasDefault)) return {};
  return { ...(resumedModelId ? { resumedModelId } : {}), ...(resumedModelWasDefault ? { resumedModelWasDefault } : {}) };
}

type LaunchSelectionInput = { -readonly [K in keyof AgentExecutorRunInput]: AgentExecutorRunInput[K] } & { keepCliDefaults?: boolean; selectionSource?: 'discovery' };

/** Pin known choices before the launch environment is scoped to the provider. */
export function prepareLaunchModel(input: LaunchSelectionInput, defaults: LaunchModelDefaults) {
  const policy = verifiedOfferPolicy(input.agentId);
  // A saved model is not a pick, and the checks for a pick could refuse it. It stays in `resumedModelId`.
  if (!policy) return;
  const resumed = !input.resumedModelWasDefault && input.resumeSessionId ? input.resumedModelId : undefined;
  const chosen = [input.model, resumed, policy.hostDefault(defaults)].find(named);
  if (chosen) input.model = chosen;
  else delete input.model;
}

function pinSavedModel(input: LaunchSelectionInput): void {
  const saved = savedModel(input);
  if (named(input.model) || !saved) return;
  // A CLI resumed without a model can switch to its current default, so the session's own one is named.
  input.model = saved;
  // The person chose no model here, so the effort is left to the CLI as well.
  if (input.resumedModelWasDefault) input.selectionSource = 'discovery';
}

function usesCliModel({ input, def, trace }: {
  input: LaunchSelectionInput;
  def: RuntimeAgentDef;
  trace: ExecutorScope['startupTrace'];
}): boolean {
  // Runs pin the picker's concrete ID before any prompt is sent. Explicitly requested parity keeps
  // the CLI's configured default unless an explicit effort needs the same advertised-choice check.
  if (!input.keepCliDefaults) return false;
  if (verifiedOfferPolicy(def.id)) return false;
  if (input.model === 'default') delete input.model;
  if (input.reasoning) return false;
  // A runtime can require current catalog evidence even for an explicit model in parity mode.
  if (expectedModel(input) && def.validateLaunchModel) return false;
  pinSavedModel(input);
  // CLI parity delegates selection to the runtime, so there is no discovery interval to time.
  if (def.recordStartupTimings) trace?.({ name: 'model.discovery-skipped', phase: 'point' });
  return true;
}

function requireVerifiedSelection(id: string, selection: { model: string; resolution: { status: string } }) {
  const policy = verifiedOfferPolicy(id);
  if (!policy) return;
  if (selection.resolution.status !== 'resolved' || !selection.model || selection.model === 'default') {
    throw new RuntimeSelectionError(policy.noOffer);
  }
}

function permitsCliDefault(input: LaunchSelectionInput): boolean {
  if (verifiedOfferPolicy(input.agentId)) return false;
  const tools = input.allowedTools || input.disallowedTools || input.disableNativeBuiltins || input.nativeCapabilities;
  return Boolean(input.reasoning || input.cliParity === false || tools);
}

export async function selectRunModel({ scope, input, def, launch, spawnEnv }: {
  scope: Pick<ExecutorScope, 'agentRuntime' | 'failBeforeSpawn' | 'startupTrace'>; input: LaunchSelectionInput;
  def: RuntimeAgentDef; launch: ConfirmedAgentLaunchResolution; spawnEnv: NodeJS.ProcessEnv;
}, _optional: Record<string, never> = {}): Promise<ModelCatalogSnapshot | undefined> {
  if (usesCliModel({ input, def, trace: scope.startupTrace })) return undefined;
  try {
    const trace = scope.startupTrace;
    const required = { def, context: launchModelContext({ input, launch, spawnEnv }), ...(input.reasoning === undefined ? {} : { effort: input.reasoning }) };
    const models = scope.agentRuntime.models;
    const work = () => models.resolveForLaunch(required, { startupTrace: trace, allowCliDefault: permitsCliDefault(input) });
    const selection = await timeStartupWork({ name: 'model.discovery', trace, work });
    requireVerifiedSelection(def.id, selection);
    // A concrete pin can come from discovery alone. Preserve that distinction for CLI defaults.
    if (!required.context.model && allowsDiscovery(input, def)) input.selectionSource = 'discovery';
    if (selection.resolution.status === 'unresolved') delete input.model;
    else input.model = selection.model;
    // The resolved level replaces an empty or legacy effort, so buildArgs always names a real level.
    if (selection.effort !== undefined) input.reasoning = selection.effort;
    return selection.catalog;
  } catch (error) {
    // Only the shared validator's deliberately public refusal may supply a detail.
    return scope.failBeforeSpawn({ runId: input.runId, code: refusalCode(error), cause: error, message: error instanceof RuntimeSelectionError ? `AgentExecutor: ${errorMessageOf({ error })}` : 'AgentExecutor: choose a concrete model and supported effort from this agent’s model list; the selection could not be resolved for this launch.' });
  }
}

function refusalCode(error: unknown) {
  return error instanceof ResumedModelUnknownError ? error.code : 'AGENT_MODEL_UNRESOLVED';
}

function allowsDiscovery(input: LaunchSelectionInput, def: RuntimeAgentDef) {
  // The person picked this model when the session started.
  if (savedModel(input) && !input.resumedModelWasDefault) return false;
  return !input.reasoning || Boolean(verifiedOfferPolicy(def.id));
}
