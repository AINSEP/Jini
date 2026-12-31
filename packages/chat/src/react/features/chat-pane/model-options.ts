import { concreteModelOptions, modelIdentityKind, modelReasoningOptions } from '@jini-ai/agent-runtime/model-selection';
export { modelReasoningOptions, concreteModelOptions as pickerModelOptions };
import type { I18nAdapter } from '../../slots.js';
import type { ChatPaneAgent } from './types.js';

// Model names and timestamps are metadata; only surrounding picker copy is translated.
const passthrough: I18nAdapter['t'] = key => key;

export function isConcretePickerModel({ id }: { id: string }, _optional: Record<string, never> = {}): boolean {
  return modelIdentityKind({ id }) === 'concrete';
}
export function configuredPickerModel(agent: ChatPaneAgent): string | undefined {
  if (agent.supportsConcreteModelSelection === false) return undefined;
  const resolution = agent.defaultModelResolution;
  return resolution?.status === 'resolved' && isConcretePickerModel({ id: resolution.id }) ? resolution.id : undefined;
}
export function pickerModelLabel(agent: ChatPaneAgent | undefined, requested?: string, t: I18nAdapter['t'] = passthrough): string {
  if (!agent) return t('Choose model');
  const id = !requested || requested === 'default' ? configuredPickerModel(agent) : requested;
  if (!id || !isConcretePickerModel({ id })) return t('Choose model');
  return concreteModelOptions(agent).find((row) => row.id === id)?.label || id;
}
export function pickerModelValue(agent: ChatPaneAgent, requested?: string): string {
  const id = requested && requested !== 'default' ? requested : configuredPickerModel(agent);
  return id && concreteModelOptions(agent).some((row) => row.id === id) ? id : '';
}
export function pickerCatalogNote(agent: ChatPaneAgent, t: I18nAdapter['t'] = passthrough): string | undefined {
  const catalog = agent.modelCatalog;
  if (catalog?.freshness === 'stale') return `${t('Cached')} · ${catalog.fetchedAt}`;
  // While the host is still probing, the live list has not failed yet: the rows are the
  // cached/fallback list the inventory contract says to show meanwhile, not an offline verdict.
  if (agent.discoveryPending) return undefined;
  if (catalog?.freshness === 'offline-fallback' || !catalog && agent.models) return t('Suggested models');
  return undefined;
}

// The vendor word each CLI's own icon already shows beside the bar label (owner 2026-10-18).
// Agents not listed keep every word: a Cursor icon says nothing about whether a model is GPT.
const BAR_VENDOR_WORDS: Readonly<Record<string, readonly string[]>> = {
  claude: ['claude', 'anthropic'] as const,
  codex: ['gpt', 'openai'] as const,
  antigravity: ['gemini', 'google'] as const,
};
// Every vendor word above; a name too long for the bar gives its vendor up first, so the model stays readable.
const ALL_VENDOR_WORDS: ReadonlySet<string> = new Set(Object.values(BAR_VENDOR_WORDS).flat());
/** Characters of a model name the composer bar shows before "…" (owner, 2026-12-31). */
const BAR_LABEL_CAP = 10;
// A lowercase provider route in front of the model: "openai / gpt-5.2", "openrouter/openai/gpt-5.2".
const PROVIDER_ROUTE = /^(?:[a-z0-9._-]+\s*\/\s*)+(?=\S)/;
// A bare catalog id ("claude-opus-5-5", "gpt-6-astra[1m]", "anthropic/claude-sonnet-5") rather than a display name.
const RAW_MODEL_ID = /^(?:[a-z0-9._-]+\/)*[a-z0-9][a-z0-9._-]*(?:\[[^\]]*\])?$/;
const BRAND_CASING: Readonly<Record<string, string>> = { gpt: 'GPT' };

function prettifyRawModelId(id: string, { keepDates = false }: { keepDates?: boolean } = {}): string[] {
  // A routing prefix ("anthropic/") is the full name's job; the bar names only the model.
  // The caller proved RAW_MODEL_ID, so the first '[' can only start its trailing context suffix.
  const tokens = id.slice(id.lastIndexOf('/') + 1).split('[', 1)[0]!.split(/[-_]+/).filter((token) => token && (keepDates || !/^\d{8}$/.test(token)));
  const words: string[] = [];
  for (const token of tokens) {
    const previous = words[words.length - 1];
    // Dash-separated version digits read as one dotted version: "5-5" → "5.5".
    // A kept 8-digit date stays its own word, never a version part.
    if (/^\d{1,7}$/.test(token) && previous && /^\d+(?:\.\d+)*$/.test(previous)) words[words.length - 1] = `${previous}.${token}`;
    else words.push(BRAND_CASING[token] ?? token.charAt(0).toUpperCase() + token.slice(1));
  }
  return words;
}

/**
 * A catalog row's display name: a bare raw id ("claude-opus-5-5", which offline fallback lists carry)
 * reads as "Claude Opus 5.5"; a human label is kept as written. Still exact: a date or context suffix
 * stays, and a routed id ("anthropic/…") is left whole, since its prefix names a different model.
 * @example friendlyModelLabel({ label: 'claude-haiku-4-5-20251001' }) // "Claude Haiku 4.5 20251001"
 * @complexity O(n) in the label length. Pure.
 */
export function friendlyModelLabel({ label }: { label: string }, _options: Record<string, never> = {}): string {
  if (!RAW_MODEL_ID.test(label) || label.includes('/')) return label;
  const suffix = label.indexOf('[');
  const words = prettifyRawModelId(label, { keepDates: true }).join(' ');
  return suffix === -1 ? words : `${words} ${label.slice(suffix)}`;
}

/**
 * The composer bar's compact model name: the catalog label (or a prettified raw id when the catalog
 * has no label), minus its provider route and the leading vendor word the agent's icon already conveys.
 * A name still over 10 characters also drops any other vendor's word, then is capped with "…".
 * The full label stays in the drop-up list and the trigger's tooltip.
 * @example shortModelLabel({ label: 'GPT-6.1-Sol', agentId: 'codex' }) // "6.1 Sol"
 * @example shortModelLabel({ label: 'claude-opus-5-5', agentId: 'claude' }) // "Opus 5.5"
 * @example shortModelLabel({ label: 'openai / gpt-5.2' }) // "GPT 5.2"
 * @complexity O(n) in the label length. Pure.
 */
export function shortModelLabel({ label, agentId }: { label: string; agentId?: string | undefined }, _options: Record<string, never> = {}): string {
  const trimmed = label.trim().replace(PROVIDER_ROUTE, '');
  const raw = RAW_MODEL_ID.test(trimmed);
  const words = raw ? prettifyRawModelId(trimmed) : trimmed.split(/[\s-]+/).filter(Boolean);
  const vendors = (agentId && BAR_VENDOR_WORDS[agentId]) || [];
  const first = words[0]?.toLowerCase() ?? '';
  // A display name with no vendor word to drop is shown as the catalog wrote it.
  const normalized = raw ? words.join(' ') : trimmed;
  const tooLong = normalized.length > BAR_LABEL_CAP && ALL_VENDOR_WORDS.has(first);
  const short = words.length > 1 && (vendors.includes(first) || tooLong) ? words.slice(1).join(' ') : normalized;
  return short.length > BAR_LABEL_CAP ? `${short.slice(0, BAR_LABEL_CAP).trimEnd()}…` : short;
}
