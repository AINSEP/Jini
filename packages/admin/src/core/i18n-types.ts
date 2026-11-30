import type { BASE_COMMON_I18N } from "./i18n-common-base.js";

/** The admin's translated locales; English uses the source keys. */
export type AdminTranslationLocale = keyof typeof BASE_COMMON_I18N;

/** One translation per fixed key, preserving the key tuple's length at compile time. */
export type TranslationRow<Keys extends readonly string[]> = { readonly [Index in keyof Keys]: string };

