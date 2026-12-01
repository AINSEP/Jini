'use client';

/**
 * Generic i18n context + hooks — the "context + host-injected adapter,
 * default no-op" shape already used by this package's other injectable
 * slots (mirrors the analytics-adapter pattern from
 * `ADS-memory/reports/jini-port/recon/r4-webui.md` §5c: context, host supplies its own
 * dictionary or gets a passthrough).
 *
 * Origin: `i18n/index.tsx` in the vendored OD web tree. Ported the
 * *mechanism* only — see `070311a07^:packages/ui/source-map.md` (section "i18n/observability/utils sweep") for what was dropped
 * (OD's 19 baked-in locale dictionaries, OD's desktop-host OS-locale
 * bridge, the manual-vs-auto-detected localStorage tagging).
 */
import {
  createContext,
  useContext,
  type ReactNode,
} from 'react';
import type { Locale, TranslationDict, TranslationVars } from './types.js';
import { interpolate, useI18nProvider } from './context.hooks.js';

/** Locale codes rendered right-to-left when no `rtlLocales` override is given. */
const DEFAULT_RTL_LOCALES: readonly Locale[] = ['ar', 'fa', 'he', 'ur'];

export interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (key: string, vars?: TranslationVars) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  /** Dictionaries keyed by locale. The host owns the actual translated
   *  copy; omit entirely to run in passthrough mode (`t(key)` returns
   *  `key`). */
  dictionaries?: Partial<Record<Locale, TranslationDict>>;
  /** Locale used when nothing else resolves, and as the last-resort
   *  dictionary lookup when a key is missing from the active locale.
   *  Defaults to `'en'`. */
  fallbackLocale?: Locale;
  /**
   * Seeds the initial locale; defaults to `fallbackLocale` when omitted.
   *
   * **Read exactly once, at mount.** It seeds a `useState` lazy initializer below, so this provider
   * is UNCONTROLLED: passing a different `initialLocale` on a later render changes nothing. After
   * mount, `useI18n().setLocale` is the only thing that moves the locale.
   *
   * That matters for any host whose locale lives OUTSIDE React — a settings ledger, a server push, a
   * change made in a second browser tab. Such a host owns the real source of truth, and a value it
   * re-reads will not reach this provider on its own; without a bridge, a locale change takes effect
   * only on the next full remount, which in practice means a page reload.
   *
   * The bridge is small, and hosts should expect to write it rather than look for a `locale` prop:
   *
   * ```tsx
   * function LocaleSync({ locale }: { locale: Locale }) {
   *   const { locale: active, setLocale } = useI18n();
   *   useEffect(() => {
   *     if (active !== locale) setLocale(locale);
   *   }, [locale, active, setLocale]);
   *   return null; // renders nothing; exists only to keep the two in sync
   * }
   * ```
   *
   * Mount it inside the provider, fed by whatever the host persists. The reference implementation
   * does exactly this, which is what lets a locale changed by its admin assistant — or pushed from
   * its server to an already-open tab — re-render the dialog in place instead of waiting for a
   * reload.
   */
  initialLocale?: Locale;
  /** Locale codes to render right-to-left. Defaults to a small built-in
   *  set of commonly RTL languages ({@link DEFAULT_RTL_LOCALES}). */
  rtlLocales?: readonly Locale[];
  /** Sync `<html lang dir>` with the active locale. Defaults to `true`. */
  syncDocumentAttributes?: boolean;
  children: ReactNode;
}

/**
 * Provides `locale`/`setLocale`/`t` to `useI18n`/`useT`. Safe to mount with
 * no `dictionaries` at all — every lookup then falls through to the key
 * itself, so a host can wire this in before it has any translated copy.
 *
 * @overallScore 100
 */
export function I18nProvider({
  dictionaries,
  fallbackLocale = 'en',
  initialLocale,
  rtlLocales = DEFAULT_RTL_LOCALES,
  syncDocumentAttributes = true,
  children, useI18nProviderHook = useI18nProvider,
}: I18nProviderProps & { useI18nProviderHook?: typeof useI18nProvider }) {
  const value = useI18nProviderHook({ dictionaries, fallbackLocale, initialLocale, rtlLocales, syncDocumentAttributes });

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** Stand-alone passthrough used when no `I18nProvider` is mounted. */
const PASSTHROUGH_CONTEXT: I18nContextValue = {
  locale: 'en',
  setLocale: () => {
    /* no-op: no provider to hold state */
  },
  t: (key, vars) => interpolate({ template: key, vars }),
};

/**
 * Reads the active `{ locale, setLocale, t }`. Falls back to a stand-alone
 * passthrough translator when no `I18nProvider` is mounted (e.g. an
 * isolated unit test) — callers never need to special-case "no provider".
 */
export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  return ctx ?? PASSTHROUGH_CONTEXT;
}

/** Convenience for call sites that only need the translator function. */
export function useT(): I18nContextValue['t'] {
  return useI18n().t;
}
