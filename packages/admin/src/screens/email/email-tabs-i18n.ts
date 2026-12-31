import { tabValues as tabes } from "../../screen-copy/email/es.js";
import { tabValues as tabfr } from "../../screen-copy/email/fr.js";
import { tabValues as tabde } from "../../screen-copy/email/de.js";
import { tabValues as tabit } from "../../screen-copy/email/it.js";
import { tabValues as tabptBR } from "../../screen-copy/email/pt-BR.js";
import { tabValues as tabid } from "../../screen-copy/email/id.js";
import { tabValues as tabpl } from "../../screen-copy/email/pl.js";
import { tabValues as tabtr } from "../../screen-copy/email/tr.js";
import { tabValues as tabhu } from "../../screen-copy/email/hu.js";
import { tabValues as tabru } from "../../screen-copy/email/ru.js";
import { tabValues as tabuk } from "../../screen-copy/email/uk.js";
import { tabValues as tabar } from "../../screen-copy/email/ar.js";
import { tabValues as tabfa } from "../../screen-copy/email/fa.js";
import { tabValues as tabur } from "../../screen-copy/email/ur.js";
import { tabValues as tabhi } from "../../screen-copy/email/hi.js";
import { tabValues as tabbn } from "../../screen-copy/email/bn.js";
import { tabValues as tabth } from "../../screen-copy/email/th.js";
import { tabValues as tabja } from "../../screen-copy/email/ja.js";
import { tabValues as tabko } from "../../screen-copy/email/ko.js";
import { tabValues as tabzhCN } from "../../screen-copy/email/zh-CN.js";
import { tabValues as tabzhTW } from "../../screen-copy/email/zh-TW.js";
import { keys } from "../../screen-copy/email/keys.js";
/**
 * @file Copy for the wired Email tabs and template editor. English keys follow email-i18n.ts.
 * Each row has one value per EMAIL_TAB_LOCALES entry; the tuple keeps all 21 translations required.
 * Placeholders are literal tokens, including the double braces used in template examples.
 */
import type { TranslationRow } from "../../core/i18n-types.js";

export const EMAIL_TAB_LOCALES = ["es", "fr", "de", "it", "pt-BR", "id", "pl", "tr", "hu", "ru", "uk", "ar", "fa", "ur", "hi", "bn", "th", "ja", "ko", "zh-CN", "zh-TW"] as const;

type Translations = TranslationRow<typeof EMAIL_TAB_LOCALES>;

export const EMAIL_TAB_ROWS: readonly (readonly [key: string, translations: Translations])[] = keys.map((key, index) => [key, [
  tabes[index]!,
  tabfr[index]!,
  tabde[index]!,
  tabit[index]!,
  tabptBR[index]!,
  tabid[index]!,
  tabpl[index]!,
  tabtr[index]!,
  tabhu[index]!,
  tabru[index]!,
  tabuk[index]!,
  tabar[index]!,
  tabfa[index]!,
  tabur[index]!,
  tabhi[index]!,
  tabbn[index]!,
  tabth[index]!,
  tabja[index]!,
  tabko[index]!,
  tabzhCN[index]!,
  tabzhTW[index]!,
]]);

export const EMAIL_TABS_DICT: Record<string, Record<string, string>> = Object.fromEntries(
  EMAIL_TAB_LOCALES.map((locale, index) => [locale, Object.fromEntries(EMAIL_TAB_ROWS.map(([key, values]) => {
    return [key, values[index]!];
  }))]),
);
