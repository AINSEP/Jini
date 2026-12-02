/** Renderer-local dictionaries use the shared UI interpolation and stable fallback translator. */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { interpolate, translateKey } from '../../features/i18n/interpolate.js';

export type TranslationVars = Record<string, string | number>;
export interface TranslationDict {
  [key: string]: string;
}

export interface I18nContextValue {
  t: (key: string, vars?: TranslationVars) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  /** The host owns the actual translated copy; omit to run in passthrough mode (`t(key)` returns `key`). */
  dictionary?: TranslationDict;
  children: ReactNode;
}

/** Provides `t` to `useT`/`useI18n`. Safe to mount with no `dictionary` — every lookup falls through to the key itself. */
export function I18nProvider({ dictionary, children }: I18nProviderProps) {
  const value = useMemo<I18nContextValue>(
    () => ({
      t: (key: string, vars?: TranslationVars) => interpolate({ template: dictionary?.[key] ?? key, vars }),
    }),
    [dictionary],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

const PASSTHROUGH: I18nContextValue = {
  t: translateKey,
};

/** Reads the active `{ t }`. Falls back to a passthrough translator when no {@link I18nProvider} is mounted. */
export function useI18n(): I18nContextValue {
  return useContext(I18nContext) ?? PASSTHROUGH;
}

/** Convenience for call sites that only need the translator function. */
export function useT(): I18nContextValue['t'] {
  return useI18n().t;
}
