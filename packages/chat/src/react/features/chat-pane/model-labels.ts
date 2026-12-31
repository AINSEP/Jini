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

// The routing prefix of an id written inside a display name ("Team · openrouter/llama-4").
const INLINE_ROUTE_PREFIX = /(^|\s)(?:[a-z0-9][a-z0-9._-]*\/)+(?=[a-z0-9])/g;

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

function compactName(words: string[], normalized: string, agentId?: string): string {
  if (words.length < 2) return normalized;
  const first = words[0]!.toLowerCase();
  const vendors = agentId ? BAR_VENDOR_WORDS[agentId] : undefined;
  const tooLong = normalized.length > BAR_LABEL_CAP && ALL_VENDOR_WORDS.has(first);
  return vendors?.includes(first) || tooLong ? words.slice(1).join(' ') : normalized;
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
  if (label === 'Choose model') return label;
  const trimmed = label.trim().replace(PROVIDER_ROUTE, '').replace(INLINE_ROUTE_PREFIX, '$1');
  const raw = RAW_MODEL_ID.test(trimmed);
  const words = raw ? prettifyRawModelId(trimmed) : trimmed.split(/[\s-]+/).filter(Boolean);
  // A display name with no vendor word to drop is shown as the catalog wrote it.
  const short = compactName(words, raw ? words.join(' ') : trimmed, agentId);
  const characters = Array.from(short);
  return characters.length > BAR_LABEL_CAP ? characters.slice(0, BAR_LABEL_CAP).join('').trimEnd() + '…' : short;
}

// Previous character-based sizing
/**
 * The composer bar's compact model name: the catalog label (or a prettified raw id when the catalog
 * has no label), minus the leading vendor word the agent's icon already conveys, capped with "…".
 * The full label stays in the drop-up list and the trigger's tooltip.
 */
/**
 * The composer bar's compact model name: the catalog label (or a prettified raw id when the catalog
 * has no label), minus the leading vendor word the agent's icon already conveys and any routing
 * prefix. Length is left to CSS, which cuts only what does not fit: a character cap cut the model
 * name off in a bar with room to spare. The full label stays in the drop-up list and the trigger's
 * tooltip.
 * @example shortModelLabel({ label: 'GPT-6.1-Sol', agentId: 'codex' }) // "6.1 Sol"
 * @example shortModelLabel({ label: 'claude-opus-5-5', agentId: 'claude' }) // "Opus 5.5"
 * @example shortModelLabel({ label: 'Team · openrouter/llama-4' }) // "Team · llama-4"
 * @complexity O(n) in the label length. Pure.
 */
export function flexibleModelLabel({ label, agentId }: { label: string; agentId?: string | undefined }, _options: Record<string, never> = {}): string {
  const trimmed = label.trim().replace(PROVIDER_ROUTE, '');
  const raw = RAW_MODEL_ID.test(trimmed);
  const words = raw ? prettifyRawModelId(trimmed) : trimmed.split(/[\s-]+/).filter(Boolean);
  const vendors = (agentId && BAR_VENDOR_WORDS[agentId]) || [];
  const dropVendor = words.length > 1 && vendors.includes(words[0]!.toLowerCase());
  // A display name with no vendor word to drop is shown as the catalog wrote it.
  const normalized = raw ? words.join(' ') : trimmed.replace(INLINE_ROUTE_PREFIX, '$1');
  return dropVendor ? words.slice(1).join(' ') : normalized;
}
