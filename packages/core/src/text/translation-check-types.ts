import type { LocaleDictionary } from './dictionary-translator.js';

export type TranslationRule = 'missing' | 'identical' | 'placeholders' | 'dead' | 'stale' | 'empty';
export interface TranslationIssue {
  readonly rule: TranslationRule;
  readonly locale: string;
  readonly key: string;
  readonly expected?: readonly string[];
  readonly actual?: readonly string[];
}
export interface TranslationReport { readonly issues: readonly TranslationIssue[] }
export interface TranslationCheckInput {
  readonly catalogs: LocaleDictionary;
  /** Authoritative active keys; required when catalogs.en is absent. Values are English source. */
  readonly english?: Readonly<Record<string, string>>;
}
export type EnglishSourceHasher = (required: { source: string }) => string;
export interface TranslationCheckOptions {
  /** Defaults to the catalog's own locale codes except en. Pass the host inventory to find absent locales. */
  readonly locales?: readonly string[];
  /** Same shape as Tovu's SAME_AS_ENGLISH: English key → reviewed locale codes. */
  readonly allowSameAsEnglish?: Readonly<Record<string, readonly string[]>>;
  /** Locale → English key → source hash recorded when that translation was reviewed. */
  readonly sourceHashes?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly hashSource?: EnglishSourceHasher;
}

/** Own-property reads matter for source keys such as "constructor" and "__proto__". */
export function ownValue<T>({ record, key }: { record: Readonly<Record<string, T>>; key: string }): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}
