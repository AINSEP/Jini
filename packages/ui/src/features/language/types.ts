/**
 * Origin: the inline `language` tab body in `SettingsDialog.tsx` (a
 * radio-tile grid over a fixed locale list), GENERIC per
 * `ADS-memory/reports/jini-port/recon/r6-god-component-internals.md` §1.3. OD's own fixed
 * 19-locale `LOCALES`/`LOCALE_LABEL` tables are product content, not ported
 * — a host supplies its own `LocaleOption[]`, same convention
 * `@jini-ai/ui`'s `features/i18n` already established for
 * `I18nProvider`'s `dictionaries` prop.
 */
/** One host-supplied selectable locale, shared with the settings tab. */
export interface LocaleOption {
  code: string;
  label: string;
}
