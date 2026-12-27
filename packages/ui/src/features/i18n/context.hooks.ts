import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLoadedDictionary } from './use-loaded-dictionary.js';
import { interpolate } from './interpolate.js';
import type { I18nContextValue } from './context.js';
import type { Locale, LocaleDictionaryLoaders, TranslationDict, TranslationVars } from './types.js';
import { detectInitialLocale, type LocalePersistencePort, type SystemLocaleDetector } from './locale.js';

/** Maintain the locale, persistence, document attributes, and translated context value. */
export function useI18nProvider<D extends TranslationDict>({ dictionaries, dictionaryLoaders, fallbackLocale, initialLocale, rtlLocales, detectSystemLocale, persistence, syncDocumentAttributes }: {
  dictionaries: Partial<Record<Locale, D>> | undefined;
  dictionaryLoaders?: LocaleDictionaryLoaders<D> | undefined;
  fallbackLocale: Locale;
  initialLocale: Locale | undefined;
  rtlLocales: readonly Locale[];
  detectSystemLocale: SystemLocaleDetector | undefined;
  persistence: LocalePersistencePort | undefined;
  syncDocumentAttributes: boolean;
}, _options = {}) {
  const supportedLocales = useMemo(
    () => [...new Set([...Object.keys(dictionaries ?? {}), ...Object.keys(dictionaryLoaders ?? {})])],
    [dictionaries, dictionaryLoaders],
  );

  const [locale, setLocaleState] = useState<Locale>(() =>
    initialLocale ??
    detectInitialLocale({
      supportedLocales,
      fallbackLocale,
      persistence,
      detectSystemLocale,
    }),
  );

  const active = useLoadedDictionary({ locale, dictionaries, loaders: dictionaryLoaders });
  const fallback = useLoadedDictionary({ locale: fallbackLocale, dictionaries, loaders: dictionaryLoaders });
  useLocaleDocumentAttributes({ locale, rtlLocales, syncDocumentAttributes });

  const setLocale = useCallback(
    (next: Locale) => {
      setLocaleState(next);
      persistence?.setStoredLocale(next);
    },
    [persistence],
  );

  const t = useCallback(
    (key: string, vars?: TranslationVars): string => {
      const raw = active?.[key] ?? fallback?.[key] ?? key;
      return interpolate({ template: raw, vars });
    },
    [active, fallback],
  );

  const value = useMemo<I18nContextValue>(() => ({ locale, setLocale, t }), [locale, setLocale, t]);

  return value;
}


function useLocaleDocumentAttributes({ locale, rtlLocales, syncDocumentAttributes }: { locale: Locale; rtlLocales: readonly Locale[]; syncDocumentAttributes: boolean }, _options = {}) {
  // Keep <html lang="…" dir="…"> in sync so screen readers and CSS hooks
  // pick the right language token/direction without every component
  // re-deriving it.
  useEffect(() => {
    if (!syncDocumentAttributes || typeof document === 'undefined') return;
    const dir = rtlLocales.includes(locale) ? 'rtl' : 'ltr';
    document.documentElement.setAttribute('lang', locale);
    document.documentElement.setAttribute('dir', dir);
  }, [locale, rtlLocales, syncDocumentAttributes]);
}
