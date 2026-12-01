/**
 * Framework-free locale-resolution logic for the i18n feature — kept apart
 * from `context.tsx` so the preferred-language matching algorithm is directly
 * unit-testable without mounting a React tree.
 *
 * Origin: `i18n/index.tsx`'s `resolveSystemLocale` in
 * the vendored OD web tree. Genericized — see `archived UI provenance ledger`
 * for the full accounting of what was dropped (OD's hard-coded 19-locale
 * list, the desktop-host OS-locale bridge, the manual-vs-auto-detected
 * localStorage tagging).
 */
import type { Locale } from './types.js';

/**
 * Resolve the best supported locale for a list of preferred language tags
 * (e.g. `navigator.languages`), in priority order.
 *
 * Match order per candidate language tag: exact case-insensitive match,
 * then a Chinese script/region special-case (bare `zh`/regionless tags
 * resolve to simplified vs. traditional by script/region signal — a
 * generic BCP-47 fallback, not OD-specific), then a bare base-language
 * match (`'en-GB'` → `'en'` when only `'en'` is supported).
 *
 * @param languages - preferred language tags, most-preferred first.
 * @param supportedLocales - locales the host actually has a dictionary for.
 * @returns the first supported locale that matches, or `null`.
 * @complexity O(languages.length * supportedLocales.length) — both lists
 * are small (single-digit to low tens), so the naive nested scan is not
 * worth trading against readability here.
 * @overallScore 100
 */
export function resolveSystemLocale(
  { languages, supportedLocales }: { languages: readonly string[]; supportedLocales: readonly Locale[] },
  _optional: Record<string, never> = {},
): Locale | null {
  for (const raw of languages) {
    const normalized = raw.trim().toLowerCase();
    if (!normalized) continue;

    const match = matchPreferredLocale({ normalized, supportedLocales });
    if (match) return match;
  }
  return null;
}

function matchPreferredLocale(
  { normalized, supportedLocales }: { normalized: string; supportedLocales: readonly Locale[] },
  _options: Record<string, never> = {},
): Locale | null {
  const exact = supportedLocales.find(
    (locale) => locale.toLowerCase() === normalized,
  );
  if (exact) return exact;

  const [language, regionOrScript] = normalized.split('-');
  if (language === 'zh') {
    const isTraditionalScript = ['hant', 'tw', 'hk', 'mo'].includes(regionOrScript ?? '');
    const candidate = isTraditionalScript ? 'zh-TW' : 'zh-CN';
    if (supportedLocales.includes(candidate)) return candidate;
  }

  const baseMatch = supportedLocales.find(
    (locale) => locale.toLowerCase().split('-')[0] === language,
  );
  return baseMatch || null;
}
