import { CHAT_DICTIONARIES } from '../../i18n/dictionaries/index.js';
import { interpolate } from '../hooks/context.js';
import type { I18nAdapter } from '../slots.js';

const localeTags: ReadonlyMap<string, keyof typeof CHAT_DICTIONARIES> = new Map(
  (Object.keys(CHAT_DICTIONARIES) as (keyof typeof CHAT_DICTIONARIES)[])
    .map((tag) => [tag.toLowerCase(), tag]),
);

function chineseLocale(subtags: string[]): 'zh-CN' | 'zh-TW' {
  if (subtags.includes('hant')) return 'zh-TW';
  if (subtags.includes('hans')) return 'zh-CN';
  return subtags.some((tag) => ['tw', 'hk', 'mo'].includes(tag)) ? 'zh-TW' : 'zh-CN';
}

function bundledLocale(locale: string): keyof typeof CHAT_DICTIONARIES {
  const normalized = locale.trim().toLowerCase().replaceAll('_', '-');
  const [language, ...subtags] = normalized.split('-');
  const exact = localeTags.get(normalized);
  if (exact) return exact;
  if (language === 'zh') return chineseLocale(subtags);
  if (language === 'pt') return 'pt-BR';
  return localeTags.get(language ?? '') ?? 'en';
}

function ownTranslation(dictionary: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(dictionary, key) ? dictionary[key] : undefined;
}

export function createBundledChatI18n(requestedLocale: string): I18nAdapter {
  const locale = bundledLocale(requestedLocale);
  const dictionary = CHAT_DICTIONARIES[locale];
  return {
    locale,
    t: (key, vars) => interpolate(
      ownTranslation(dictionary, key) ?? ownTranslation(CHAT_DICTIONARIES.en, key) ?? key,
      vars,
    ),
  };
}
