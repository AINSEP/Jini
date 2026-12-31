/** Shared discovery normalization and timeout/error contracts; no native adapters. */
import type { DetectedAgent } from '../types.js';
import type { DiscoveredModel, ModelCatalogSnapshot, RuntimeModelOption, RuntimeReasoningOption } from '@jini-ai/core/contracts/agents';

export function modelIdentityKind({ id }: { id: string }, _optional: Record<string, never> = {}): DiscoveredModel['identityKind'] {
  const token = id.slice(id.lastIndexOf('/') + 1);
  if (/^(default|auto|adaptive|smart|deep|rush|ultimate|premium|balanced|fast|vercel-ai-gateway|grok-build)$/i.test(token) || /(?:^|[-/])gateway$/i.test(id)) return 'routing-mode';
  if (/^(opus|sonnet|haiku|fable|best|latest|claude|gemini|gpt|codex|swe)(?:\[.*\])?$/i.test(token) || /(?:^|[-/])latest$/i.test(id)) return 'alias';
  return 'concrete';
}
export function normalizeDiscoveredModels({ models }: { models: readonly RuntimeModelOption[] }, _optional: Record<string, never> = {}): DiscoveredModel[] {
  const seen = new Set<string>();
  return models.flatMap((row) => {
    if (!row.id || row.id === 'default' || seen.has(row.id)) return [];
    seen.add(row.id);
    return [{ ...row, identityKind: row.identityKind ?? modelIdentityKind({ id: row.id }) }];
  });
}
type DefaultResolutionLike = { status: string; id?: string };

/** The concrete launch id a catalog row contributes, or undefined when it contributes none. */
function concreteRowId({ row }: { row: RuntimeModelOption }): string | undefined {
  const id = row.resolvedId || (row.identityKind === 'routing-mode' || row.identityKind === 'alias' ? undefined : row.id);
  return id && modelIdentityKind({ id }) === 'concrete' ? id : undefined;
}

/** Add one row's concrete choice; first position wins, a raw-id label is upgraded later. */
function addConcreteChoice({ choices, row }: { choices: Map<string, RuntimeModelOption>; row: RuntimeModelOption }): void {
  const id = concreteRowId({ row });
  if (!id) return;
  // Older cached inventories can attach a default-policy label to a resolved concrete ID.
  const label = row.id === 'default' || /^default\b/i.test(row.label) ? id : row.label;
  const existing = choices.get(id);
  if (!existing) {
    choices.set(id, { ...row, id, label, identityKind: 'concrete' });
    return;
  }
  if (existing.label === id && label !== id) choices.set(id, { ...existing, label });
}

/** The resolved concrete default id when it is missing from `choices`, else undefined. */
function missingResolvedDefaultId({ choices }: { choices: Map<string, RuntimeModelOption> }, { resolution }: { resolution?: DefaultResolutionLike | undefined } = {}): string | undefined {
  if (resolution?.status !== 'resolved' || !resolution.id) return undefined;
  return modelIdentityKind({ id: resolution.id }) === 'concrete' && !choices.has(resolution.id) ? resolution.id : undefined;
}

/** Concrete picker choices, shared with server-side selection validation.
 * Aliases contribute their resolved ID; routing modes never become launch IDs.
 * Preserves first position and upgrades raw labels. Pure; O(rows) time and space.
 */
export function concreteModelOptions({ models = [], supportsConcreteModelSelection, defaultModelResolution }: {
  models?: readonly RuntimeModelOption[];
  supportsConcreteModelSelection?: boolean;
  defaultModelResolution?: DefaultResolutionLike;
}, _options = {}): RuntimeModelOption[] {
  if (supportsConcreteModelSelection === false) return [];
  const choices = new Map<string, RuntimeModelOption>();
  for (const row of models) addConcreteChoice({ choices, row });
  const options: RuntimeModelOption[] = [...choices.values()];
  // A host may publish a resolved default outside its visible catalog. Preserve its concrete ID.
  const hiddenDefaultId = missingResolvedDefaultId({ choices }, { resolution: defaultModelResolution });
  if (hiddenDefaultId) options.unshift({ id: hiddenDefaultId, label: hiddenDefaultId, identityKind: 'concrete' });
  return distinctLabels(options);
}
/** Two models can be published under one name (a provider or context variant). Name each by its id too. O(rows). */
function distinctLabels(options: RuntimeModelOption[]): RuntimeModelOption[] {
  const uses = new Map<string, number>();
  for (const { label } of options) uses.set(label, (uses.get(label) ?? 0) + 1);
  return options.map(row => uses.get(row.label)! > 1 && row.label !== row.id ? { ...row, label: `${row.label} (${row.id})` } : row);
}
/**
 * The effort levels every picker offers, in display order. The owner's rule (2026-12-14): show the
 * real levels only. A synthetic "Default" hid which level a run actually got, and the CLI-specific
 * extremes (`none`, `minimal`, `off`, `max`, `ultra`, `persistent`) are not offered either.
 */
export const PICKER_REASONING_LEVEL_IDS: readonly string[] = ['low', 'medium', 'high', 'xhigh'];

/** `PICKER_REASONING_LEVEL_IDS` as picker options, for runtimes whose CLI spells the levels the same way. */
export const PICKER_REASONING_OPTIONS: readonly RuntimeReasoningOption[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'XHigh' },
];

/**
 * Saved or host-sent efforts that no picker offers any more. Each one maps to the selected model's
 * default level instead of being refused, so an old saved setting keeps launching. Anything else
 * that is not offered is still refused, by name, by `validateRuntimeModelSelection`.
 */
export const LEGACY_REASONING_IDS: readonly string[] = ['default', 'none', 'minimal', 'off', 'max', 'ultra', 'persistent'];

/** Keeps the picker levels of `levels`, in their given order. Pure; O(n). */
export function pickerReasoningLevels({ levels }: { levels: readonly RuntimeReasoningOption[] }, _options = {}): RuntimeReasoningOption[] {
  return levels.filter(level => PICKER_REASONING_LEVEL_IDS.includes(level.id));
}

/** Effort choices for one model, shared by launch validation and browser pickers.
 * The selected model's own catalog levels win over the agent-wide list; both are narrowed to the
 * picker levels. Before 2026-12-14, the runtime's advertised Default survived model narrowing; an
 * explicit empty list stayed empty apart from that Default. Neither holds now, since Default is not
 * a picker level.
 * Suffix-based runtimes carry effort in the model ID instead.
 * Pure; O(n) time and space in the offered levels, preserving first labels and ordering.
 */
export function modelReasoningOptions({ agent, model }: {
  agent: { reasoningOptions?: readonly RuntimeReasoningOption[]; reasoningInModelId?: { levels: readonly RuntimeReasoningOption[] } };
  model?: Pick<RuntimeModelOption, 'reasoning'> | undefined;
}, _options = {}): RuntimeReasoningOption[] {
  if (agent.reasoningInModelId) return [];
  const levels = model?.reasoning ?? agent.reasoningOptions ?? [];
  const choices = new Map<string, RuntimeReasoningOption>();
  for (const level of pickerReasoningLevels({ levels })) if (!choices.has(level.id)) choices.set(level.id, level);
  return [...choices.values()];
}

type ReasoningDefaultsAgent = Parameters<typeof modelReasoningOptions>[0]['agent'] & { defaultReasoning?: string | undefined };
type ReasoningDefaultsModel = Pick<RuntimeModelOption, 'reasoning' | 'defaultReasoning'>;

/**
 * The level a picker preselects and a launch without an effort uses: the level the CLI itself runs
 * at with no effort flag. The model's catalog default first, then the agent's, then `medium`, then
 * the first offered level. Only offered levels are returned; `undefined` when none are offered.
 * Pure; O(n) in the offered levels.
 */
export function defaultReasoningFor({ agent, model }: { agent: ReasoningDefaultsAgent; model?: ReasoningDefaultsModel | undefined }, _options = {}): string | undefined {
  const offered = modelReasoningOptions({ agent, model });
  const candidates = [model?.defaultReasoning, agent.defaultReasoning, 'medium'];
  return candidates.find(id => id !== undefined && offered.some(option => option.id === id)) ?? offered[0]?.id;
}

/**
 * The effort a launch or a hydrated picker should carry. An offered level passes through. An empty
 * or legacy value (see `LEGACY_REASONING_IDS`) becomes `defaultReasoningFor`. Any other value is
 * returned unchanged, so launch validation can refuse it with its own name in the message.
 * Pure; O(n) in the offered levels.
 */
export function normalizeReasoningSelection({ agent, model, effort }: { agent: ReasoningDefaultsAgent; model?: ReasoningDefaultsModel | undefined; effort?: string | undefined }, _options = {}): string | undefined {
  const trimmed = effort?.trim();
  if (trimmed && modelReasoningOptions({ agent, model }).some(option => option.id === trimmed)) return trimmed;
  if (!trimmed || LEGACY_REASONING_IDS.includes(trimmed)) return defaultReasoningFor({ agent, model });
  return trimmed;
}
export class ProbeTimeout extends Error {}
/** A probe timeout that can stop counting while its check waits for a turn. Pauses nest. */
export interface ProbeClock {
  pause(): void;
  resume(): void;
}

function startProbeClock({ timeoutMs, expire }: { timeoutMs: number; expire: () => void }): ProbeClock & { stop(): void } {
  let remaining = timeoutMs;
  let pauses = 0;
  let stopped = false;
  let since = Date.now();
  let timer = setTimeout(expire, timeoutMs);
  return {
    pause() {
      if (pauses++ > 0 || stopped) return;
      clearTimeout(timer);
      remaining -= Date.now() - since;
    },
    resume() {
      if (--pauses > 0 || stopped) return;
      since = Date.now();
      timer = setTimeout(expire, Math.max(0, remaining));
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/** Cancellation always reaches the effect port. A broken port cannot hold callers indefinitely. */
export async function withModelProbeTimeout<T>({ work, timeoutMs }: { work: (signal: AbortSignal) => Promise<T>; timeoutMs: number }, { parent, onClock }: { parent?: AbortSignal | undefined; onClock?: ((clock: ProbeClock) => void) | undefined } = {}): Promise<T> {
  if (parent?.aborted) throw new ProbeTimeout('Probe cancelled');
  const controller = new AbortController();
  let rejectStopped!: (reason: ProbeTimeout) => void;
  const stopped = new Promise<never>((_resolve, reject) => { rejectStopped = reject; });
  // `parent` was not aborted above and nothing has awaited since, so listening is enough.
  const abortListener = () => { controller.abort(); rejectStopped(new ProbeTimeout('Probe cancelled')); };
  parent?.addEventListener('abort', abortListener, { once: true });
  const clock = startProbeClock({ timeoutMs, expire: () => { controller.abort(); rejectStopped(new ProbeTimeout('Probe timed out')); } });
  onClock?.(clock);
  try { return await Promise.race([work(controller.signal), stopped]); }
  finally { clock.stop(); parent?.removeEventListener('abort', abortListener); }
}
export class ModelProbeError extends Error {
  constructor(readonly code: ModelCatalogSnapshot['diagnostics'][number]['code'], options?: ErrorOptions) { super(code, options); }
}

/** The concrete id a pick launches: the explicit model, else the resolved default (if any). */
function selectedModelId({ agent, modelId }: { agent: Pick<DetectedAgent, 'models' | 'reasoningOptions' | 'reasoningInModelId' | 'defaultModelResolution'>; modelId?: string | undefined }): string | undefined {
  if (modelId && modelId !== 'default') return modelId;
  const resolution = agent.defaultModelResolution;
  return resolution?.status === 'resolved' ? resolution.id : undefined;
}

function canDelegateDefault(agent: Pick<DetectedAgent, 'reasoningInModelId'>, allowCliDefault = false) {
  // Only launch can delegate an unknown default. Picker validation still requires evidence.
  return allowCliDefault && !agent.reasoningInModelId;
}

/** Refusal for an unknown model, or an effort the selected model does not offer. */
export function validateRuntimeModelSelection({ agent, agentId, modelId, effort }: { agent: Pick<DetectedAgent, 'models' | 'reasoningOptions' | 'reasoningInModelId' | 'defaultModelResolution'>; agentId: string; modelId?: string | undefined; effort?: string | undefined }, options: { allowCliDefault?: boolean } = {}): string | null {
  const choices = concreteModelOptions(agent);
  const resolvedId = selectedModelId({ agent, modelId });
  const model = choices.find(candidate => candidate.id === resolvedId);
  if (modelId && modelId !== 'default' && !model) return `Unknown model '${modelId}' for '${agentId}'. Available models: ${choices.map(candidate => candidate.id).join(', ')}.`;
  // A legacy effort is not refused: launch maps it to the selected model's default level.
  if (!effort || LEGACY_REASONING_IDS.includes(effort)) return null;
  // Default must resolve before checking model-specific effort; agent-wide levels can differ.
  if (!model) return canDelegateDefault(agent, options.allowCliDefault) ? null
    : `Default model for '${agentId}' is unresolved. Pick a concrete model before choosing effort.`;
  // Suffix-based runtimes own effort in the model id; a second effort setting would disagree.
  const levels = modelReasoningOptions({ agent, model });
  if (!levels.some(candidate => candidate.id === effort)) return `Unknown effort '${effort}' for '${agentId}'. Available effort levels: ${levels.map(candidate => candidate.id).join(', ')}.`;
  return null;
}

