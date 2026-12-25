import { useEffect, useMemo, useState } from 'react';
import { EN, type ChatDictionary } from '../../i18n/dictionaries/en.js';
import { chatDictionaryLoaders } from '../../i18n/dictionaries/load.js';
import { interpolate } from '../hooks/context.js';
import type { I18nAdapter } from '../slots.js';

type TranslatedLocale = keyof typeof chatDictionaryLoaders;

const localeTags: ReadonlyMap<string, TranslatedLocale> = new Map(
  (Object.keys(chatDictionaryLoaders) as TranslatedLocale[])
    .map((tag) => [tag.toLowerCase(), tag]),
);

function chineseLocale(subtags: string[]): 'zh-CN' | 'zh-TW' {
  if (subtags.includes('hant')) return 'zh-TW';
  if (subtags.includes('hans')) return 'zh-CN';
  return subtags.some((tag) => ['tw', 'hk', 'mo'].includes(tag)) ? 'zh-TW' : 'zh-CN';
}

function bundledLocale(locale: string): TranslatedLocale | 'en' {
  const normalized = locale.trim().toLowerCase().replaceAll('_', '-');
  const [language, ...subtags] = normalized.split('-');
  const exact = localeTags.get(normalized);
  if (exact) return exact;
  if (language === 'zh') return chineseLocale(subtags);
  if (language === 'pt') return 'pt-BR';
  return localeTags.get(language ?? '') ?? 'en';
}

function ownTranslation(dictionary: Readonly<Record<string, string>> | undefined, key: string): string | undefined {
  return dictionary && Object.hasOwn(dictionary, key) ? dictionary[key] : undefined;
}

function createBundledChatI18n(locale: string, dictionary: ChatDictionary | undefined): I18nAdapter {
  return {
    locale,
    t: (key, vars) => interpolate(
      ownTranslation(dictionary, key) ?? ownTranslation(EN, key) ?? key,
      vars,
    ),
  };
}

function useChatDictionary(locale: TranslatedLocale | 'en' | undefined) {
  const [loaded, setLoaded] = useState<Partial<Record<TranslatedLocale, ChatDictionary>>>({});
  const dictionary = locale && locale !== 'en' ? loaded[locale] : undefined;

  useEffect(() => {
    if (!locale || locale === 'en' || dictionary) return undefined;
    let active = true;
    void chatDictionaryLoaders[locale]().then(translation => {
      if (active) setLoaded(previous => ({ ...previous, [locale]: translation }));
    }, () => {
      // English keeps chat usable if this optional chunk cannot be loaded.
    });
    return () => { active = false; };
  }, [locale, dictionary]);

  return dictionary;
}

export function useChatI18n(adapter: I18nAdapter | undefined, requestedLocale: string | undefined): I18nAdapter | undefined {
  const locale = adapter || requestedLocale === undefined ? undefined : bundledLocale(requestedLocale);
  const dictionary = useChatDictionary(locale);
  const bundled = useMemo(() => locale && createBundledChatI18n(locale, dictionary), [locale, dictionary]);
  return adapter ?? bundled;
}
