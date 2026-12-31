import { isAllowedEndpointUrl } from '../../utils/endpoint-policy.js';
import {
  API_KEY_CROSS_VENDOR_WARNING,
  API_KEY_TOO_SHORT_WARNING,
  CUSTOM_PRESET_ID,
  MIN_PLAUSIBLE_API_KEY_LENGTH,
} from './constants.js';
import type {
  AgentCliEnvFieldSpec,
  AgentDiagnostic,
  AgentExecutableRepair,
  AgentExecutableSource,
  AgentModelOption,
  AgentTestState,
  ApiKeyWarning,
  ByokConfig,
  ByokProviderCredentials,
  ByokRequiredField,
  ExecutionCardAgent,
  ExecutionConfig,
  ExecutionMode,
  LocalCliConfig,
  ProviderPreset,
  ReasoningModelGroup,
} from '@jini-ai/core/contracts/execution';

/**
 * Pure decision logic for the execution tab. Everything here is total and
 * side-effect free so the React layer stays a thin renderer — same split the
 * `privacy` and `integrations` tabs use.
 */

/**
 * Accepts only absolute http(s) URLs pointing somewhere a credentialed request
 * may go. Origin: `isValidApiBaseUrl`. A blank string is *not* valid here;
 * callers decide whether blank is allowed (it is, for fixed-origin gateways,
 * which resolve their own endpoint).
 *
 * This used to check the scheme and nothing else, which accepted
 * `http://169.254.169.254/` and every RFC1918 address — an operator-supplied
 * endpoint that this tab then pairs with a real API key and persists. The
 * host policy now lives in one shared module; see `utils/endpoint-policy.ts`
 * for why it is a browser-safe copy of `@jini-ai/agent-runtime`'s guard rather
 * than an import of it, and for the DNS-aware layer that complements it at
 * connection time.
 */
export function isValidApiBaseUrl({ raw }: { raw: string }, _optional: Record<string, never> = {}): boolean {
  return isAllowedEndpointUrl({ raw });
}

/** Splits a catalog into the two chip rows the origin rendered. Presets with
 *  no `kind` fall into `protocols` so a host that ignores the distinction
 *  still gets one populated row rather than two empty ones. */
export function groupPresets({ presets }: { presets: readonly ProviderPreset[] }, _optional: Record<string, never> = {}): {
  protocols: readonly ProviderPreset[];
  gateways: readonly ProviderPreset[];
} {
  const protocols: ProviderPreset[] = [];
  const gateways: ProviderPreset[] = [];
  for (const preset of presets) {
    if (preset.custom) continue;
    if (preset.kind === 'gateway') gateways.push(preset);
    else protocols.push(preset);
  }
  return { protocols, gateways };
}

/** The preset the current config points at, or `null` for custom/manual.
 *  Matches on id first (stable across base-URL edits), falling back to the
 *  origin's protocol+baseUrl match so a config written by an older catalog
 *  still resolves. */
export function resolveSelectedPreset(
  { presets, config }: { presets: readonly ProviderPreset[]; config: ByokConfig },
  _optional: Record<string, never> = {},
): ProviderPreset | null {
  if (config.providerId === null) return null;
  const byId = presets.find((preset) => !preset.custom && preset.id === config.providerId);
  if (byId) return byId;
  return (
    presets.find(
      (preset) =>
        !preset.custom && preset.protocol === config.protocol && preset.baseUrl === config.baseUrl,
    ) ?? null
  );
}

/** Whether a preset needs an API key. Defaults to `true`; only an explicit
 *  `requiresApiKey: false` opts out. */
export function presetRequiresApiKey({ preset }: { preset: ProviderPreset | null }, _optional: Record<string, never> = {}): boolean {
  return preset?.requiresApiKey !== false;
}

/** Fixed-origin gateways resolve their own endpoint, so the Base URL field is
 *  hidden rather than shown-and-ignored. Origin: `showBaseUrlField`. */
export function showsBaseUrlField({ preset }: { preset: ProviderPreset | null }, _optional: Record<string, never> = {}): boolean {
  return preset?.fixedOrigin !== true;
}

/**
 * Which required fields are still blank or invalid. Returned in render order
 * so a caller can surface the first offender without re-sorting.
 */
export function missingRequiredFields(
  { config, preset }: { config: Pick<ByokConfig, 'apiKey' | 'baseUrl' | 'model'>; preset: ProviderPreset | null },
  _optional: Record<string, never> = {},
): readonly ByokRequiredField[] {
  const missing: ByokRequiredField[] = [];
  if (presetRequiresApiKey({ preset }) && !config.apiKey.trim()) missing.push('apiKey');
  if (showsBaseUrlField({ preset }) && !isValidApiBaseUrl({ raw: config.baseUrl })) missing.push('baseUrl');
  if (!config.model.trim()) missing.push('model');
  return missing;
}

/**
 * The catalog entry that claims this key MORE specifically than the selected preset does — i.e. the
 * vendor the operator most likely meant to paste it into. `null` when no other row recognises the
 * string, or when the selection's own claim is at least as specific as any rival's.
 *
 * "More specific" is prefix LENGTH, not catalog order. `sk-or-v1-…` starts with both OpenRouter's
 * `sk-or-` and OpenAI's `sk-`; the longer prefix is the truer claim, and deciding it by row position
 * would make the message move when someone reorders the catalog. The same comparison gives the
 * selected preset a tie: a host row that legitimately takes `sk-ant-` keys (an Anthropic-compatible
 * proxy) claims them exactly as strongly as Anthropic does and so keeps them, silently.
 *
 * @param key - The trimmed key text as typed.
 * @param preset - The selected preset. Required: with no selection there is no "wrong field" to be
 *   in, and on custom/manual any vendor's key may be exactly right.
 * @param presets - The catalog to recognise foreign keys against.
 * @returns The foreign owner, or `null` for silence.
 * @complexity O(n·m) — n presets, m the length of the longest prefix. Catalogs are single-digit
 *   rows of authored data, and `startsWith` short-circuits on the first differing character.
 */
function foreignKeyOwner(
  key: string,
  preset: ProviderPreset,
  presets: readonly ProviderPreset[],
): ProviderPreset | null {
  // -1, not 0, so a preset with no prefix of its own still loses every comparison rather than tying
  // with one. Azure ships no prefix and must still be told when it is holding an Anthropic key.
  let bestClaim =
    preset.apiKeyPrefix && key.startsWith(preset.apiKeyPrefix) ? preset.apiKeyPrefix.length : -1;
  let owner: ProviderPreset | null = null;
  for (const candidate of presets) {
    const prefix = candidate.apiKeyPrefix;
    if (!prefix || candidate.custom || candidate.id === preset.id) continue;
    if (prefix.length > bestClaim && key.startsWith(prefix)) {
      owner = candidate;
      bestClaim = prefix.length;
    }
  }
  return owner;
}

/** What a pasted key's start says about its provider. See {@link recognizeKeyProvider}. */
export type KeyProviderGuess =
  | { kind: 'empty' }
  | { kind: 'recognised'; preset: ProviderPreset }
  | { kind: 'shared'; candidates: readonly ProviderPreset[] }
  | { kind: 'unknown' };

/**
 * Which catalog row a pasted key most likely belongs to, read from the rows' own `apiKeyPrefix`.
 * Only a guess for the person to confirm: nothing here sends the key anywhere or blocks it.
 *
 * The longest matching prefix wins, as in {@link foreignKeyOwner}, when exactly one row has it. The
 * key is `shared`, and the caller must ask which provider it is for, when several rows have that
 * prefix, or when it is the start of a longer prefix in the same catalog (`sk-` under `sk-ant-` and
 * `sk-or-`, so used by several services). `candidates` then lists every row whose prefix fits the
 * key, longest prefix first, so the caller can offer each of them.
 *
 * @complexity O(n²) over the catalog's rows, which are a handful of authored entries.
 */
export function recognizeKeyProvider(
  { apiKey, presets }: { apiKey: string; presets: readonly ProviderPreset[] },
  _optional: Record<string, never> = {},
): KeyProviderGuess {
  const key = apiKey.trim();
  if (!key) return { kind: 'empty' };
  const prefixLength = (preset: ProviderPreset) => preset.apiKeyPrefix?.length ?? 0;
  const fits = presets
    .filter((preset) => !preset.custom && preset.apiKeyPrefix && key.startsWith(preset.apiKeyPrefix))
    .sort((a, b) => prefixLength(b) - prefixLength(a));
  const [best, next] = fits;
  if (!best) return { kind: 'unknown' };
  const tied = next !== undefined && prefixLength(next) === prefixLength(best);
  if (tied || prefixIsShared({ preset: best, presets })) return { kind: 'shared', candidates: fits };
  return { kind: 'recognised', preset: best };
}

/** Whether another row's prefix starts with this row's, so this prefix alone names no one service. */
function prefixIsShared({ preset, presets }: { preset: ProviderPreset; presets: readonly ProviderPreset[] }): boolean {
  const own = preset.apiKeyPrefix ?? '';
  return presets.some((other) => {
    const prefix = other.apiKeyPrefix;
    return other !== preset && !other.custom && prefix !== undefined && prefix.length > own.length && prefix.startsWith(own);
  });
}

/**
 * The advisory "that key looks wrong" remark for the current draft, or `null` for silence.
 *
 * Warns ONLY on what it can positively recognise as wrong, and there are exactly two such things:
 * a key wearing another catalogued vendor's prefix (pasted into the wrong provider's field), and a
 * key shorter than {@link MIN_PLAUSIBLE_API_KEY_LENGTH} (the reported Chrome-autofilled PASSWORD).
 * Everything else — including every shape this package has never seen — is silence.
 *
 * That direction is the whole design, and it is the fix for a real reported defect. This function
 * used to ask "does the key match the selected preset's pattern?" and warn when it did not: a
 * positive allowlist, which false-positives the instant a vendor issues a shape the catalog has not
 * been taught. That happened within hours of shipping — an operator pasted a working Google Gemini
 * key and was told it did not look like a Google API key. A catalog can prove a string belongs to
 * vendor X; it can never prove a string belongs to nobody. Do not re-derive an allowlist here, and
 * do not add a per-provider branch: the conditions above are the only two that hold without one.
 *
 * ADVISORY ONLY, also by construction: this returns a message, not a validity verdict. No caller may
 * use it to disable a control or gate a submit — a client-side guess must never be able to block a
 * working credential. It is deliberately absent from {@link missingRequiredFields}, which IS a gate.
 *
 * @param config - The active BYOK draft; only `apiKey` is read.
 * @param preset - The resolved preset, or `null` on custom/manual, which is exempt from the
 *   cross-vendor arm (see {@link foreignKeyOwner}) but not from the length floor.
 * @param presets - The catalog to recognise foreign keys against. Defaults to empty, which is why
 *   omitting it costs the cross-vendor arm and gains nothing else: an under-informed rule must
 *   degrade toward silence, never toward guessing.
 * @returns A translatable {@link ApiKeyWarning}, or `null` when there is nothing to say.
 * @complexity O(n·m) via {@link foreignKeyOwner}; the length check is O(1).
 */
export function apiKeyFormatWarning(
  { config, preset }: { config: ByokConfig; preset: ProviderPreset | null },
  { presets = [] }: { presets?: readonly ProviderPreset[] | undefined } = {},
): ApiKeyWarning | null {
  const key = config.apiKey.trim();
  if (!key) return null;
  if (preset) {
    const owner = foreignKeyOwner(key, preset, presets);
    if (owner) {
      return {
        message: API_KEY_CROSS_VENDOR_WARNING,
        vars: { vendor: owner.title, provider: preset.title },
      };
    }
  }
  if (key.length < MIN_PLAUSIBLE_API_KEY_LENGTH) {
    return { message: API_KEY_TOO_SHORT_WARNING, vars: {} };
  }
  return null;
}

/**
 * The credentials a given preset would use — the active selection's live
 * top-level fields when `preset` IS the current selection, otherwise that
 * preset's own saved draft (`config.savedByProviderId`), or blank/preset
 * defaults when it has never been configured. This is the read side of the
 * per-provider keying `ByokConfig.savedByProviderId` documents: every preset
 * chip must be judged against ITS OWN credentials, never whichever provider
 * happens to be active right now.
 */
export function credentialsForPreset(
  { config, preset }: { config: ByokConfig; preset: ProviderPreset | null },
  _optional: Record<string, never> = {},
): ByokProviderCredentials {
  if (!preset || preset.custom || config.providerId === preset.id) {
    return { apiKey: config.apiKey, baseUrl: config.baseUrl, model: config.model, maxTokens: config.maxTokens };
  }
  return (
    config.savedByProviderId?.[preset.id] ?? { apiKey: '', baseUrl: preset.baseUrl, model: '', maxTokens: undefined }
  );
}

/** A provider chip renders a filled status dot when ITS OWN saved credentials
 *  (not necessarily the active selection's) satisfy its required fields —
 *  see `credentialsForPreset`. */
export function isProviderConfigured({ config, preset }: { config: ByokConfig; preset: ProviderPreset | null }, _optional: Record<string, never> = {}): boolean {
  if (!preset) return false;
  return missingRequiredFields({ config: credentialsForPreset({ config, preset }), preset }).length === 0;
}

/** True when the operator typed something into Base URL that isn't a URL —
 *  distinct from "hasn't typed anything yet", which is not an error state. */
export function isBaseUrlInvalid(config: ByokConfig): boolean {
  return Boolean(config.baseUrl.trim()) && !isValidApiBaseUrl({ raw: config.baseUrl });
}

/**
 * Selecting a preset first snapshots the OUTGOING provider's live credentials
 * into `savedByProviderId` (so they aren't lost), then loads the INCOMING
 * preset's own saved draft — or, if it has never been configured, blank
 * credentials seeded with its base URL. Static preferred models are suggestions, not picks.
 *
 * This deliberately does NOT carry the outgoing provider's API key/base URL
 * forward as a shared default the way the single-`ByokConfig` design used to:
 * that sharing is exactly what let an unrelated preset's chip read as
 * "configured" off of whichever provider was last active (see
 * `isProviderConfigured`'s doc and `ByokConfig.savedByProviderId`'s header).
 * Each preset now keeps only what was actually saved for IT.
 */
export function nextConfigForPresetSelect({ config, preset }: { config: ByokConfig; preset: ProviderPreset }, _optional: Record<string, never> = {}): ByokConfig {
  const savedByProviderId = { ...config.savedByProviderId };
  if (config.providerId !== null) {
    savedByProviderId[config.providerId] = {
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
      ...ownMaxTokens(config),
    };
  }
  if (preset.custom) {
    return { ...config, providerId: null, savedByProviderId };
  }
  // The outgoing provider's limit must not ride along with the incoming one.
  const rest: ByokConfig = { ...config };
  delete rest.maxTokens;
  return {
    ...rest,
    providerId: preset.id,
    protocol: preset.protocol,
    ...presetCredentials(savedByProviderId[preset.id], preset),
    savedByProviderId,
  };
}

/** A preset's saved draft, or blank credentials with the preset's base URL. */
function presetCredentials(saved: ByokProviderCredentials | undefined, preset: ProviderPreset): ByokProviderCredentials {
  return {
    apiKey: saved?.apiKey ?? '',
    baseUrl: saved?.baseUrl ?? preset.baseUrl,
    model: saved?.model ?? '',
    ...(saved ? ownMaxTokens(saved) : {}),
  };
}

/** An own `maxTokens: undefined` means the person cleared the field; a missing key means the form
 *  never held one. Copying a draft keeps that difference. */
function ownMaxTokens(draft: ByokProviderCredentials): Pick<ByokProviderCredentials, 'maxTokens'> {
  return Object.hasOwn(draft, 'maxTokens') ? { maxTokens: draft.maxTokens } : {};
}

/** Mode changes never discard BYOK credentials — flipping to Local CLI and
 *  back must not make the operator retype their key. */
export function nextConfigForModeChange(
  { config, mode }: { config: ExecutionConfig; mode: ExecutionMode },
  _optional: Record<string, never> = {},
): ExecutionConfig {
  return config.mode === mode ? config : { ...config, mode };
}

/** Parses the optional max-tokens field. Blank means "use the model default"
 *  (`undefined`); anything non-positive or non-numeric is rejected as
 *  `undefined` rather than silently stored as 0. */
export function parseMaxTokens({ raw }: { raw: string }, _optional: Record<string, never> = {}): number | undefined {
  // Blank becomes zero; the integer check also rejects NaN and infinities.
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed <= 0) return undefined;
  return parsed;
}

/** Local-CLI agents, installed first, then alphabetical — the origin grouped
 *  by installed/not-installed and this preserves that read order. */
export function sortDetectedAgents<T extends { installed: boolean; label: string }>(
  { agents }: { agents: readonly T[] },
  _optional: Record<string, never> = {},
): readonly T[] {
  return [...agents].sort((a, b) => {
    if (a.installed !== b.installed) return a.installed ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
}

/**
 * Splits the CLI grid into what to show up front and what sits behind the "Show N not installed"
 * toggle. Installed CLIs are the ones an operator can pick, so a long tail of uninstalled cards
 * buried every setting below the grid. The selected agent always stays visible even when it is
 * not installed (a stale pick after an uninstall), so the current choice is never hidden.
 */
export function partitionAgentsByInstalled<T extends { id: string; installed: boolean }>(
  { agents, selectedAgentId }: { agents: readonly T[]; selectedAgentId: string | null | undefined },
  _optional: Record<string, never> = {},
): { visible: T[]; collapsed: T[] } {
  const visible: T[] = [];
  const collapsed: T[] = [];
  for (const agent of agents) {
    (agent.installed || agent.id === selectedAgentId ? visible : collapsed).push(agent);
  }
  return { visible, collapsed };
}

/**
 * Strips a redundant trailing agent name from a CLI's `--version` output, so
 * "1.2.3 (Claude Code)" renders as "1.2.3" beside a card already titled
 * "Claude Code". Origin: `cleanAgentVersionLabel`.
 *
 * Only a trailing occurrence is removed, and only when it matches the agent's
 * own label — a version string that legitimately *contains* the name earlier
 * on is left intact rather than mangled.
 */
export function cleanAgentVersionLabel({ label, version }: { label: string; version: string | null | undefined }, _optional: Record<string, never> = {}): string {
  if (!version) return '';
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return version
    .replace(new RegExp(`\\s*\\(${escaped}\\)\\s*$`, 'i'), '')
    .replace(new RegExp(`\\s+${escaped}\\s*$`, 'i'), '')
    .trim();
}

/** English label keys for `agentMetaLabel`, passed in so this stays a pure
 *  function rather than reaching for a translator. */
export interface AgentMetaLabels {
  authRequired: string;
  authUnknown: string;
  installed: string;
  notInstalled: string;
}

/**
 * The one-line status under an agent's name, and the tooltip behind it.
 *
 * Auth trouble outranks the version string: an operator whose CLI is installed
 * but signed out needs to see that, and "1.2.3" would read as everything being
 * fine. The tooltip then carries the detail (`authMessage`) or the resolved
 * binary path, so the card stays one line without discarding either.
 */
export function agentMetaLabel(
  { agent, labels }: { agent: ExecutionCardAgent; labels: AgentMetaLabels },
  _optional: Record<string, never> = {},
): { text: string; title: string } {
  const authUnresolved = agent.authStatus === 'missing' || agent.authStatus === 'unknown';
  const pathTitle = agent.path ?? '';
  const title = authUnresolved ? (agent.authMessage ?? pathTitle) : pathTitle;
  if (!agent.installed) return { text: labels.notInstalled, title };
  if (agent.authStatus === 'missing') return { text: labels.authRequired, title };
  if (agent.authStatus === 'unknown') return { text: labels.authUnknown, title };
  const version = cleanAgentVersionLabel({ label: agent.label, version: agent.version });
  return { text: version || labels.installed, title };
}

/** The model an agent will actually run: the operator's explicit per-agent
 *  pick when they made one, else the first entry of whatever list the host
 *  reported, else nothing. */
export function selectedAgentModel({ config, agent }: { config: LocalCliConfig; agent: ExecutionCardAgent }, _optional: Record<string, never> = {}): string {
  const chosen = config.modelByAgentId?.[agent.id]?.trim();
  if (chosen) return chosen;
  return agent.models?.[0]?.id ?? '';
}

/** Compare the actual probe input, including the first catalog model when no pick is saved. */
export function agentTestMatches({ agentTest, config, agent }: {
  agentTest: AgentTestState; config: LocalCliConfig; agent: ExecutionCardAgent;
}, _options = {}): boolean {
  return agentTest.status !== 'idle' && agentTest.agentId === agent.id
    && (agentTest.model ?? '') === selectedAgentModel({ config, agent });
}

/** Human label for the model an agent will run, for the collapsed summary line
 *  on unselected cards. Falls back to the raw id when the host reported a
 *  model list that doesn't contain the operator's saved pick — a stale saved
 *  choice is still the choice, and hiding it would misreport what will run. */
export function agentModelSummary({ config, agent }: { config: LocalCliConfig; agent: ExecutionCardAgent }, _optional: Record<string, never> = {}): string {
  const id = selectedAgentModel({ config, agent });
  if (!id) return '';
  return agent.models?.find((model) => model.id === id)?.label ?? id;
}

/** Picking an agent card. Re-picking the selected agent is a no-op rather than
 *  a deselect — the origin had no "no agent" affordance once one was chosen,
 *  and silently clearing it on a stray second click would strand the tab in a
 *  state the operator did not ask for. */
export function nextConfigForAgentSelect({ config, agentId }: { config: ExecutionConfig; agentId: string }, _optional: Record<string, never> = {}): ExecutionConfig {
  if (config.localCli.agentId === agentId) return config;
  return { ...config, localCli: { ...config.localCli, agentId } };
}

/** Recording a per-agent model pick. Keyed by agent id so switching agents and
 *  back preserves each one's own choice — see `LocalCliConfig`. */
export function nextConfigForAgentModel(
  { config, agentId, model }: { config: ExecutionConfig; agentId: string; model: string },
  _optional: Record<string, never> = {},
): ExecutionConfig {
  return {
    ...config,
    localCli: {
      ...config.localCli,
      modelByAgentId: { ...config.localCli.modelByAgentId, [agentId]: model },
    },
  };
}

/**
 * The effort levels a picker offers, in display order: low through xhigh (owner rule 2026-12-14).
 * Mirrors `@jini-ai/agent-runtime/model-selection`'s `PICKER_REASONING_LEVEL_IDS`, repeated here
 * so the UI hides a legacy "Default" or "Max" even when an older host still reports one.
 */
export const PICKER_REASONING_LEVEL_IDS: readonly string[] = ['low', 'medium', 'high', 'xhigh'];

/** Saved efforts from before the picker dropped them; each reads as "no level named". Mirrors
 *  `@jini-ai/agent-runtime/model-selection`'s `LEGACY_REASONING_IDS`. */
const LEGACY_REASONING_IDS: readonly string[] = ['default', 'none', 'minimal', 'off', 'max', 'ultra', 'persistent'];

/** Keeps the picker levels of `options`, in their given order. Pure; O(n). */
export function pickerReasoningOptions(
  { options }: { options: readonly AgentModelOption[] | undefined },
  _optional: Record<string, never> = {},
): AgentModelOption[] {
  return (options ?? []).filter((option) => PICKER_REASONING_LEVEL_IDS.includes(option.id));
}

/**
 * The level a run gets when no effort is named, among `options`: the model's own default, then the
 * agent's, then `medium`, then the first offered level. This is the level the reasoning control
 * preselects and the one a saved legacy value (`default`, `max`) is shown as. Pure; O(n).
 */
export function defaultReasoningLevel({ agent, model, options }: {
  agent: Pick<ExecutionCardAgent, 'defaultReasoning'>;
  model: Pick<AgentModelOption, 'defaultReasoning'> | undefined;
  options: readonly AgentModelOption[];
}, _optional: Record<string, never> = {}): string {
  const offered = (id: string | undefined): id is string => !!id && options.some((option) => option.id === id);
  return [model?.defaultReasoning, agent.defaultReasoning, 'medium'].find(offered) ?? options[0]?.id ?? '';
}

/** The reasoning-effort id an agent will actually run: the operator's
 *  explicit per-agent pick when they made one, else the level the CLI runs
 *  the selected model at with no effort named (see `defaultReasoningLevel`),
 *  else nothing. Mirrors `selectedAgentModel` — a reasoning choice is a
 *  model-catalog pick from a second, independent list. */
export function selectedAgentReasoning({ config, agent }: { config: LocalCliConfig; agent: ExecutionCardAgent }, _optional: Record<string, never> = {}): string {
  const chosen = config.reasoningByAgentId?.[agent.id]?.trim();
  // A saved "Default" or "Max" hydrates as the level the run really gets, like no pick at all.
  if (chosen && !LEGACY_REASONING_IDS.includes(chosen)) return chosen;
  const modelId = selectedAgentModel({ config, agent });
  const model = agent.models?.find((row) => row.id === modelId);
  return defaultReasoningLevel({ agent, model, options: pickerReasoningOptions({ options: agent.reasoningOptions }) });
}

/** Recording a per-agent reasoning-effort pick. Keyed by agent id for the
 *  same cross-contamination reason as `nextConfigForAgentModel`. */
export function nextConfigForAgentReasoning(
  { config, agentId, reasoning }: { config: ExecutionConfig; agentId: string; reasoning: string },
  _optional: Record<string, never> = {},
): ExecutionConfig {
  return {
    ...config,
    localCli: {
      ...config.localCli,
      reasoningByAgentId: { ...config.localCli.reasoningByAgentId, [agentId]: reasoning },
    },
  };
}

/**
 * Whether the model picker should show its free-text "Custom" input instead
 * of (or alongside) the searchable list. True when the operator explicitly
 * switched to custom mode (a UI-local toggle the host tracks, since it is not
 * itself persisted config — see `LocalCliAgentCard`), when there is nothing
 * to show a resolved value for yet, or when the current value simply isn't
 * one of the agent's known models (a value from an older/different catalog).
 * Origin: `shouldShowCustomModelInput`.
 */
export function shouldShowCustomModelInput(
  { modelValue, knownModelIds, explicitCustomMode }: { modelValue: string; knownModelIds: readonly string[]; explicitCustomMode: boolean },
  _optional: Record<string, never> = {},
): boolean {
  return explicitCustomMode || !modelValue || !knownModelIds.includes(modelValue);
}

/** The catalog entries relevant to one agent, in catalog order. Mirrors
 *  `presetsForProtocol`'s "filter the shared catalog down to what THIS
 *  context needs" shape. */
export function cliEnvFieldsForAgent(
  { fields, agentId }: { fields: readonly AgentCliEnvFieldSpec[]; agentId: string },
  _optional: Record<string, never> = {},
): readonly AgentCliEnvFieldSpec[] {
  return fields.filter((field) => field.agentId === agentId);
}

/** The operator's current value for one agent's CLI env field, or `''` when
 *  unset — the value an `<input>` should render. */
export function agentCliEnvValue({ config, agentId, envKey }: { config: LocalCliConfig; agentId: string; envKey: string }, _optional: Record<string, never> = {}): string {
  return config.envByAgentId?.[agentId]?.[envKey] ?? '';
}

/**
 * Setting (or, for a blank value, clearing) one agent's CLI env override.
 * Trims the incoming value the same way `parseMaxTokens`/`isValidApiBaseUrl`
 * treat operator input; a blank result deletes the key rather than storing
 * an empty string, and an agent whose every field is now empty is dropped
 * from the map entirely rather than left as `{}` — origin:
 * `updateAgentCliEnvValue`'s identical empty-object cleanup, minus its
 * AMR-wallet-specific `agentCliEnvIntent`/`apiKeyOverride` side channel,
 * which is product-bound (this package tracks no such intent).
 */
export function nextConfigForAgentCliEnvChange(
  { config, agentId, envKey, rawValue }: { config: ExecutionConfig; agentId: string; envKey: string; rawValue: string },
  _optional: Record<string, never> = {},
): ExecutionConfig {
  const value = rawValue.trim();
  const nextAgentEnv = { ...config.localCli.envByAgentId?.[agentId] };
  if (value) {
    nextAgentEnv[envKey] = value;
  } else {
    delete nextAgentEnv[envKey];
  }

  const envByAgentId = { ...config.localCli.envByAgentId };
  if (Object.keys(nextAgentEnv).length > 0) {
    envByAgentId[agentId] = nextAgentEnv;
  } else {
    delete envByAgentId[agentId];
  }

  return { ...config, localCli: { ...config.localCli, envByAgentId } };
}

/** The catalog field (if any) tagged as one agent's executable-path override
 *  — see `AgentCliEnvFieldSpec.kind`. At most one is expected per agent; the
 *  first match wins if a host's catalog carries more than one. */
export function binPathEnvField(
  { fields, agentId }: { fields: readonly AgentCliEnvFieldSpec[]; agentId: string },
  _optional: Record<string, never> = {},
): AgentCliEnvFieldSpec | null {
  return fields.find((field) => field.agentId === agentId && field.kind === 'binPath') ?? null;
}

/**
 * Whether a successful agent test unlocks the "use the binary that actually
 * ran" / "clear the override" repair affordance: only when the test
 * REACHED a working binary (`ok: true`) by silently falling back away from a
 * configured override that didn't work (`usedExecutableSource` is one of the
 * two `fallback-*` values) AND the host reported which path that was.
 * Returns `null` for a normal (`'primary'`) run, a failed test (nothing
 * "worked" to offer), or a fallback the host didn't name a path for — a
 * repair affordance with no destination path would be a dead-end button.
 * Origin: `codexPathRepairState`, generalized off one hardcoded agent id —
 * see this file's module doc and `binPathEnvField`.
 */
export function agentExecutableRepairState(result: {
  ok: boolean;
  usedExecutableSource?: AgentExecutableSource | undefined;
  detectedExecutablePath?: string | undefined;
}): AgentExecutableRepair | null {
  if (!result.ok) return null;
  if (result.usedExecutableSource !== 'fallback-invalid' && result.usedExecutableSource !== 'fallback-failed') {
    return null;
  }
  const detectedPath = result.detectedExecutablePath?.trim() || '';
  if (!detectedPath) return null;
  return { detectedPath, canUseDetected: true };
}

/** Resolves alias evidence to a concrete picker row; other rows retain their identity. */
function resolvedPickerModelOption(
  { model }: { model: AgentModelOption },
  _optional: Record<string, never> = {},
): AgentModelOption {
  const resolvedId = model.identityKind === 'alias' ? model.resolvedId : undefined;
  if (!resolvedId) return model;
  const label = model.label === model.id ? resolvedId : model.label;
  return { ...model, id: resolvedId, label, identityKind: 'concrete' };
}

/**
 * Builds picker rows from catalog evidence without changing the source catalog. Resolved aliases
 * share a concrete row; unresolved aliases and routing modes remain selectable as reported.
 * Keeps the first position and prefers a human label over a raw ID, including the CLI default's
 * raw-label row. No names or context variants are inferred from model IDs.
 * @returns Distinct picker rows in catalog order. No side effects or errors.
 * @complexity O(n) time and space in catalog rows, using insertion-ordered Map keys.
 */
export function pickerModelOptions(
  { models }: { models: readonly AgentModelOption[] },
  _optional: Record<string, never> = {},
): AgentModelOption[] {
  const choices = new Map<string, AgentModelOption>();
  for (const model of models) {
    const option = resolvedPickerModelOption({ model });
    const { id, label } = option;
    const existing = choices.get(id);
    if (!existing) {
      choices.set(id, option);
      continue;
    }
    // A later duplicate only upgrades an entry whose label was just its id.
    if (existing.label === id && label !== id) choices.set(id, { ...existing, label });
  }
  return distinctModelLabels([...choices.values()]);
}

/** Two models can be published under one name (a provider or context variant). Name each by its id too. O(rows). */
function distinctModelLabels(options: AgentModelOption[]): AgentModelOption[] {
  const uses = new Map<string, number>();
  for (const { label } of options) uses.set(label, (uses.get(label) ?? 0) + 1);
  return options.map(row => uses.get(row.label)! > 1 && row.label !== row.id ? { ...row, label: `${row.label} (${row.id})` } : row);
}

/** Case-insensitive substring match against a model's id or label, mirroring
 *  the origin's search box. Matches on both fields (not just the visible
 *  label) so an operator can search by the raw model id too. */
function matchesModelQuery(option: AgentModelOption, query: string): boolean {
  const haystack = `${option.id}\n${option.label}`.toLowerCase();
  return haystack.includes(query);
}

/**
 * Filters a searchable model list down to what matches the operator's typed
 * query. The currently-selected value's own option is always kept even when
 * it no longer matches — hiding the active selection out from under the
 * operator while they type would look like their pick vanished. A blank
 * query returns every option unfiltered. Origin: the `filteredOptions`
 * `useMemo` inside `SearchableModelSelect`.
 */
export function filterAgentModelOptions(
  { options, query, selectedValue }: { options: readonly AgentModelOption[]; query: string; selectedValue: string },
  _optional: Record<string, never> = {},
): readonly AgentModelOption[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return options;
  return options.filter((option) => option.id === selectedValue || matchesModelQuery(option, normalized));
}

/** The tooltip text for one `AgentDiagnostic` row: its longer `detail`
 *  followed by every directory PATH detection searched (for the
 *  `'not-on-path'` case), blank lines dropped. Returns `''` when there is
 *  nothing beyond the always-visible one-line `message`. Origin: the
 *  `tooltip` computation inside `AgentDiagnosticRow`. */
export function agentDiagnosticTooltip(diagnostic: AgentDiagnostic): string {
  return [diagnostic.detail, ...(diagnostic.searchedDirs ?? [])]
    .filter((line): line is string => typeof line === 'string' && line.length > 0)
    .join('\n');
}

/**
 * Splits a model id into its base and its reasoning-effort suffix, for a runtime that encodes
 * effort inside the id (`ExecutionCardAgent.reasoningInModelId`).
 *
 * Only a trailing `-<token>` whose token appears in `levelIds` is a level. Everything else stays
 * part of the base id — which is the whole point: `claude-opus-4-6-thinking` ends in `-thinking`,
 * which LOOKS like a modifier and is not an effort level, and reading it as one would invent a
 * `claude-opus-4-6` base that has no variants and a `thinking` level no control can render.
 *
 * @param modelId - A full model id from the agent's own catalog.
 * @param levelIds - The declared effort vocabulary (`reasoningInModelId.levels`, ids only).
 * @returns The base id and the level, or `level: null` when the id carries no recognized suffix.
 * @complexity O(k) in `levelIds.length`.
 */
export function splitReasoningModelId(
  { modelId, levelIds }: { modelId: string; levelIds: readonly string[] },
  _optional: Record<string, never> = {},
): { baseId: string; level: string | null } {
  for (const level of levelIds) {
    const suffix = `-${level}`;
    // `length > suffix.length` rather than `endsWith` alone: an id that is nothing BUT the suffix
    // has no base to split off, and splitting it would merge every such entry into one empty-id
    // group.
    if (modelId.length > suffix.length && modelId.endsWith(suffix)) {
      return { baseId: modelId.slice(0, -suffix.length), level };
    }
  }
  return { baseId: modelId, level: null };
}

/**
 * Strips a trailing effort qualifier from a model label — `Gemini 3.1 Pro (High)` -> `Gemini 3.1
 * Pro` — and only when the label really ends in the qualifier for the level its id carried.
 *
 * Deliberately narrow: it removes a parenthetical only when that parenthetical's contents match
 * THIS entry's own level (by id or by label, case-insensitively). `Claude Sonnet 4.6 (Thinking)`
 * has no level, so nothing is stripped, and a vendor label that happens to end in an unrelated
 * parenthetical keeps it.
 */
function baseLabelForLevel(label: string, level: AgentModelOption | undefined): string {
  if (!level) return label;
  const trimmed = label.trimEnd();
  if (!trimmed.endsWith(')')) return label;
  const open = trimmed.lastIndexOf('(');
  if (open < 0) return label;
  const head = trimmed.slice(0, open).trimEnd();
  const qualifier = trimmed.slice(open + 1, -1);
  // A matched terminal group always supplies both parts; the old capture fallbacks were unreachable.
  // The original head's dot did not span line breaks, and the qualifier excluded parentheses.
  if (/[\r\n\u2028\u2029]/.test(head) || qualifier.includes(')')) return label;
  const inner = qualifier.trim().toLowerCase();
  if (inner !== level.id.toLowerCase() && inner !== level.label.toLowerCase()) return label;
  return head.trim() || label;
}

/**
 * Groups an agent's model list by base model, recording for each base the effort levels it
 * ACTUALLY has.
 *
 * Derived, never declared — that is the correctness property this function exists for. Verified
 * against `agy models`' real output: `gemini-3.8-flash` has high/medium/low, `gemini-3.1-pro` has
 * ONLY high and low, `gpt-oss-120b` only medium, and `claude-sonnet-4-6` none. A fixed
 * high/medium/low control would offer `gemini-3.1-pro-medium`, which does not exist and which
 * `agy --model` rejects outright. Running the same derivation over whichever list the host
 * supplied — live from the CLI or the def's `fallbackModels` — is also what makes an offline
 * degrade behave consistently rather than differently.
 *
 * @param models - The agent's model catalog, in the order it should be offered.
 * @param levels - The declared effort vocabulary, in display order.
 * @returns One group per base id, in first-appearance order. With an empty vocabulary every id is
 *   its own bare group, so a caller needs no special case for "this agent declares nothing".
 * @complexity O(n * k) in the catalog size and the vocabulary size.
 */
export function reasoningModelGroups(
  { models, levels }: { models: readonly AgentModelOption[]; levels: readonly AgentModelOption[] },
  _optional: Record<string, never> = {},
): ReasoningModelGroup[] {
  const levelIds = levels.map((level) => level.id);
  const byBase = new Map<string, { label: string; ids: Map<string, string>; bare?: string }>();
  for (const model of models) {
    const { baseId, level } = splitReasoningModelId({ modelId: model.id, levelIds });
    const existing = byBase.get(baseId);
    const entry = existing ?? { label: baseLabelForLevel(model.label, levels.find((l) => l.id === level)), ids: new Map<string, string>() };
    if (level === null) {
      // A base listed on its own AND with variants keeps both: the bare id is the "no effort
      // stated" choice, the variants are the stated ones.
      entry.bare = model.id;
    } else {
      entry.ids.set(level, model.id);
    }
    if (!existing) byBase.set(baseId, entry);
  }
  return [...byBase.entries()].map(([baseId, entry]) => ({
    baseId,
    label: entry.label,
    // Ordered by the DECLARED vocabulary, not by catalog order, so the control's option order is
    // stable across bases even if a CLI ever lists one base's variants in a different order.
    levels: levels.filter((level) => entry.ids.has(level.id)),
    modelIdByLevel: Object.fromEntries(entry.ids),
    ...(entry.bare !== undefined ? { bareModelId: entry.bare } : {}),
  }));
}

/** The group a full model id belongs to, or `null` when the id is not in this catalog at all — a
 *  saved pick from an older/different catalog must not be silently attached to some other base. */
export function reasoningModelGroupFor(
  { groups, modelId, levelIds }: { groups: readonly ReasoningModelGroup[]; modelId: string; levelIds: readonly string[] },
  _optional: Record<string, never> = {},
): ReasoningModelGroup | null {
  if (!modelId) return null;
  const { baseId } = splitReasoningModelId({ modelId, levelIds });
  return groups.find((group) => group.baseId === baseId) ?? null;
}

/**
 * Recombines a base model and an effort level back into one model id — the value `--model`
 * actually receives.
 *
 * Never composes a string: every id it can return came out of the agent's own catalog. That is
 * what makes "switch base while a level is selected" safe — carrying `medium` from
 * `gemini-3.8-flash` over to `gemini-3.1-pro` cannot produce `gemini-3.1-pro-medium`, because
 * that base's table has no `medium` entry and the fallback below lands on a level it does have.
 *
 * @param group - The target base's derived group.
 * @param level - The level to prefer, or `null` for "no preference".
 * @returns An id from the catalog: the requested level's, else the base's bare id, else its first
 *   available level's, else the bare base id (only reachable for a group built from nothing).
 * @complexity O(1).
 */
export function modelIdForReasoningLevel({ group, level }: { group: ReasoningModelGroup; level: string | null }, _optional: Record<string, never> = {}): string {
  if (level) {
    const exact = group.modelIdByLevel[level];
    if (exact) return exact;
  }
  if (group.bareModelId !== undefined) return group.bareModelId;
  const first = group.levels[0];
  return first ? (group.modelIdByLevel[first.id] ?? group.baseId) : group.baseId;
}

/** The synthetic "Custom" preset, so the picker always has a manual escape
 *  hatch even when a host supplies zero presets. */
export function customPreset({ protocol }: { protocol: ByokConfig['protocol'] }, { title = 'Custom' }: { title?: string | undefined } = {}): ProviderPreset {
  return {
    id: CUSTOM_PRESET_ID,
    title,
    protocol,
    baseUrl: '',
    preferredModels: [],
    custom: true,
  };
}

/** Presets that speak the given protocol, excluding the custom entry. */
export function presetsForProtocol(
  { presets, protocol }: { presets: readonly ProviderPreset[]; protocol: ByokConfig['protocol'] },
  _optional: Record<string, never> = {},
): readonly ProviderPreset[] {
  return presets.filter((preset) => !preset.custom && preset.protocol === protocol);
}

/** Switching protocol by hand drops the preset selection (the old preset no
 *  longer speaks this protocol) and keeps operator-entered endpoints. Hosts
 *  seed endpoints through presets; protocol selection never chooses a vendor. */
export function nextConfigForProtocolSelect(
  { config, protocol }: { config: ByokConfig; protocol: ByokConfig['protocol'] },
  _optional: Record<string, never> = {},
): ByokConfig {
  if (config.protocol === protocol) return config;
  return {
    ...config,
    protocol,
    providerId: null,
    baseUrl: config.baseUrl.trim() ? config.baseUrl : '',
  };
}
