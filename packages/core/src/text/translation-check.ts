import {
  ownValue, type TranslationCheckInput, type TranslationCheckOptions,
  type TranslationIssue, type TranslationReport,
} from './translation-check-types.js';

/** Versioned, deterministic drift fingerprint; not a security or authenticity hash. */
export function hashEnglishSource({ source }: { source: string }): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193);
  }
  return `fnv1a32-utf16:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function placeholders({ text }: { text: string }): string[] {
  // Match the shared interpolator's {word} syntax so checks reflect runtime behavior.
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!))].sort();
}

function staleSource(
  { locale, key, source }: { locale: string; key: string; source: string },
  { sourceHashes, hashSource = hashEnglishSource }: TranslationCheckOptions = {},
): boolean {
  if (sourceHashes === undefined) return false;
  const hashes = ownValue({ record: sourceHashes, key: locale }) ?? {};
  return ownValue({ record: hashes, key }) !== hashSource({ source });
}

function valueIssues(
  { locale, key, source, value }: { locale: string; key: string; source: string; value: string },
  options: TranslationCheckOptions = {},
): TranslationIssue[] {
  const issues: TranslationIssue[] = [];
  const issue = { locale, key };
  if (value.trim() === '') issues.push({ ...issue, rule: 'empty' });
  const allowed = ownValue({ record: options.allowSameAsEnglish ?? {}, key })?.includes(locale);
  if (value === source && !allowed) issues.push({ ...issue, rule: 'identical' });
  const expected = placeholders({ text: source });
  const actual = placeholders({ text: value });
  if (JSON.stringify(expected) !== JSON.stringify(actual)) issues.push({ ...issue, rule: 'placeholders', expected, actual });
  if (staleSource({ locale, key, source }, options)) issues.push({ ...issue, rule: 'stale' });
  return issues;
}

function localeIssues(
  { locale, block, english }: { locale: string; block: Readonly<Record<string, string>>; english: Readonly<Record<string, string>> },
  options: TranslationCheckOptions = {},
): TranslationIssue[] {
  const issues: TranslationIssue[] = [];
  for (const key of Object.keys(english).sort()) {
    const value = ownValue({ record: block, key });
    if (value === undefined) issues.push({ rule: 'missing', locale, key });
    else issues.push(...valueIssues({ locale, key, source: english[key]!, value }, options));
  }
  for (const key of Object.keys(block).sort()) {
    if (!Object.hasOwn(english, key)) issues.push({ rule: 'dead', locale, key });
  }
  return issues;
}

/** Pure audit: no fallback, locale inventory, filesystem, framework or host policy is installed.
 * An explicit English inventory avoids blessing dead keys by deriving authority from translations. */
export function checkTranslations(
  { catalogs, english = ownValue({ record: catalogs, key: 'en' }) }: TranslationCheckInput,
  options: TranslationCheckOptions = {},
): TranslationReport {
  if (english === undefined) throw new Error('english-required');
  const issues: TranslationIssue[] = [];
  const locales = [...new Set(options.locales ?? Object.keys(catalogs))].filter((locale) => locale !== 'en').sort();
  for (const locale of locales) {
    const block = ownValue({ record: catalogs, key: locale }) ?? {};
    issues.push(...localeIssues({ locale, block, english }, options));
  }
  return { issues };
}
