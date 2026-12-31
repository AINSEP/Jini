import type { ProviderPreset } from '@jini-ai/core/contracts/execution';

/**
 * Reading a pasted key's start to guess its provider, for the one-box key form. Lives beside
 * `rules.ts` (which re-exports it) so that file stays under the size limit; it is pure and
 * side-effect free like the rest of the execution rules.
 */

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
 * The longest matching prefix wins, as in `foreignKeyOwner` in `rules.ts`, when exactly one row has
 * it. The key is `shared`, and the caller must ask which provider it is for, when several rows have
 * that prefix, or when it is the start of a longer prefix in the same catalog (`sk-` under `sk-ant-`
 * and `sk-or-`, so used by several services). `candidates` then lists every row whose prefix fits
 * the key, longest prefix first, so the caller can offer each of them.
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
  return presets.some((other) => other !== preset && !other.custom && extendsPrefix(other.apiKeyPrefix, own));
}

/** Whether `prefix` starts with `own` and goes further. */
function extendsPrefix(prefix: string | undefined, own: string): boolean {
  return prefix !== undefined && prefix.length > own.length && prefix.startsWith(own);
}
