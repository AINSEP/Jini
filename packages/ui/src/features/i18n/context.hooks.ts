import { useCallback, useEffect, useMemo, useState } from 'react';
import type { I18nContextValue } from './context.js';
import type { Locale, TranslationDict, TranslationVars } from './types.js';

/** Maintain the locale, document attributes, and translated context value. */
export function useI18nProvider({ dictionaries, fallbackLocale, initialLocale, rtlLocales, syncDocumentAttributes }: {
  dictionaries: Partial<Record<Locale, TranslationDict>> | undefined;
  fallbackLocale: Locale;
  initialLocale: Locale | undefined;
  rtlLocales: readonly Locale[];
  syncDocumentAttributes: boolean;
}, _options = {}) {
  // The host owns language detection and persistence; this seed is mount-only.
  const [locale, setLocale] = useState<Locale>(() => initialLocale ?? fallbackLocale);

  // Keep <html lang="…" dir="…"> in sync so screen readers and CSS hooks
  // pick the right language token/direction without every component
  // re-deriving it.
  useEffect(() => {
    if (!syncDocumentAttributes || typeof document === 'undefined') return;
    const dir = rtlLocales.includes(locale) ? 'rtl' : 'ltr';
    document.documentElement.setAttribute('lang', locale);
    document.documentElement.setAttribute('dir', dir);
  }, [locale, rtlLocales, syncDocumentAttributes]);

  const t = useCallback(
    (key: string, vars?: TranslationVars): string => {
      const raw = dictionaries?.[locale]?.[key] ?? dictionaries?.[fallbackLocale]?.[key] ?? key;
      return interpolate({ template: raw, vars });
    },
    [dictionaries, locale, fallbackLocale],
  );

  return useMemo<I18nContextValue>(() => ({ locale, setLocale, t }), [locale, setLocale, t]);
}

/** Interpolate present values and retain placeholders for missing values. */
export function interpolate({ template, vars }: { template: string; vars: TranslationVars | undefined }, _options = {}): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = vars[name];
    return value == null ? `{${name}}` : String(value);
  });
}
