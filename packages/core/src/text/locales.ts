/** Shared offered locales; an option does not certify complete host dictionary coverage.
 * Keep the inventory in core so browser pickers and server tools cannot drift apart. */
export const LOCALES = [
  { code: "en", label: "English", nativeLabel: "English", rtl: false },
  { code: "es", label: "Español", nativeLabel: "Español", rtl: false },
  { code: "id", label: "Bahasa Indonesia", nativeLabel: "Bahasa Indonesia", rtl: false },
  { code: "de", label: "Deutsch", nativeLabel: "Deutsch", rtl: false },
  { code: "zh-CN", label: "简体中文", nativeLabel: "简体中文", rtl: false },
  { code: "zh-TW", label: "繁體中文", nativeLabel: "繁體中文", rtl: false },
  { code: "pt-BR", label: "Português (Brasil)", nativeLabel: "Português (Brasil)", rtl: false },
  { code: "ru", label: "Русский", nativeLabel: "Русский", rtl: false },
  { code: "fa", label: "فارسی", nativeLabel: "فارسی", rtl: true },
  { code: "ar", label: "العربية", nativeLabel: "العربية", rtl: true },
  { code: "ja", label: "日本語", nativeLabel: "日本語", rtl: false },
  { code: "ko", label: "한국어", nativeLabel: "한국어", rtl: false },
  { code: "pl", label: "Polski", nativeLabel: "Polski", rtl: false },
  { code: "hu", label: "Magyar", nativeLabel: "Magyar", rtl: false },
  { code: "fr", label: "Français", nativeLabel: "Français", rtl: false },
  { code: "uk", label: "Українська", nativeLabel: "Українська", rtl: false },
  { code: "tr", label: "Türkçe", nativeLabel: "Türkçe", rtl: false },
  { code: "th", label: "ภาษาไทย", nativeLabel: "ภาษาไทย", rtl: false },
  { code: "it", label: "Italiano", nativeLabel: "Italiano", rtl: false },
  { code: "hi", label: "हिन्दी", nativeLabel: "हिन्दी", rtl: false },
  { code: "ur", label: "اردو", nativeLabel: "اردو", rtl: true },
  { code: "bn", label: "বাংলা", nativeLabel: "বাংলা", rtl: false },
] as const;

export type Locale = (typeof LOCALES)[number]['code'];

/** Existing admin hosts use this name for the same shared inventory. */
export const ADMIN_LOCALES = LOCALES;
export const LOCALE_NATIVE_LABELS = Object.fromEntries(
  LOCALES.map(({ code, nativeLabel }) => [code, nativeLabel]),
) as Readonly<Record<Locale, string>>;

/** Hebrew is retained for hosts offering it beyond the default inventory. */
export const RTL_LOCALES: readonly string[] = [...LOCALES.filter(({ rtl }) => rtl).map(({ code }) => code), 'he'];

/** Regional tags inherit script direction; Hebrew remains supported for host-added locales. */
export function isRtl({ locale }: { locale: string }, _optionalArgs = {}): boolean {
  return RTL_LOCALES.includes(locale.toLowerCase().split('-')[0] ?? '');
}
