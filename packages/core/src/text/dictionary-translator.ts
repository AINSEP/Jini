import { interpolateTranslation } from './translation-interpolation.js';
import { interpolate } from './template-i18n.js';

/** A dictionary indexed by caller-defined locale and English source key. */
export type LocaleDictionary = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** Locale-bound translation injected into a widget or panel hook. */
export type Translate = (key: string) => string;

export type DictionaryTranslator = ((input: {
  locale: string;
  key: string;
  vars?: Readonly<Record<string, string | number>>;
}) => string) & {
  /** Expose caller-owned copy so translation audits can detect untranslated locales despite fallback. */
  readonly dictionary: LocaleDictionary;
};

function lookup(dictionary: LocaleDictionary, locale: string, key: string): string | undefined {
  if (!Object.hasOwn(dictionary, locale)) return undefined;
  const block = dictionary[locale];
  return block && Object.hasOwn(block, key) ? block[key] : undefined;
}

/** Search the requested and explicit fallback locales, preferring feature copy within each locale. */
export function createDictionaryTranslator(
  { featureDictionary }: { featureDictionary: LocaleDictionary },
  { commonDictionary = {}, fallbackLocales = [] }: {
    commonDictionary?: LocaleDictionary | undefined;
    fallbackLocales?: readonly string[];
  } = {},
): DictionaryTranslator {
  const translate: (...args: Parameters<DictionaryTranslator>) => string =
    ({ locale, key, vars }) => {
      let template = key;
      for (const tag of new Set([locale, ...fallbackLocales])) {
        const match = lookup(featureDictionary, tag, key) ?? lookup(commonDictionary, tag, key);
        if (match !== undefined) {
          template = match;
          break;
        }
      }
      if (vars === undefined) return template;

      const ownValues: Record<string, string | number> = Object.create(null);
      for (const name of Object.getOwnPropertyNames(vars)) ownValues[name] = vars[name]!;
      return interpolate({ template, vars: ownValues });
    };

  return Object.assign(translate, { dictionary: featureDictionary });
}

/** Create a translator that reads the host's current locale on each call. */
export function createStandaloneTranslate({
  dictionaries,
  fallbackLocale = 'en',
  getLocale,
}: {
  dictionaries: LocaleDictionary;
  fallbackLocale?: string;
  getLocale: () => string;
}): (key: string, values?: Record<string, string | number>) => string {
  return (key, values) => {
    // Fall back per key so partially translated locales still inherit missing copy.
    const template = lookup(dictionaries, getLocale(), key) ?? lookup(dictionaries, fallbackLocale, key) ?? key;
    return interpolateTranslation({ template, vars: values });
  };
}
