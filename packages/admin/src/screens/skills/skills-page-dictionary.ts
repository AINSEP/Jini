import * as copyes from "../../locales/skills/es.js";
import * as copyfr from "../../locales/skills/fr.js";
import * as copyde from "../../locales/skills/de.js";
import * as copyit from "../../locales/skills/it.js";
import * as copyptBR from "../../locales/skills/pt-BR.js";
import * as copyid from "../../locales/skills/id.js";
import * as copypl from "../../locales/skills/pl.js";
import * as copytr from "../../locales/skills/tr.js";
import * as copyhu from "../../locales/skills/hu.js";
import * as copyru from "../../locales/skills/ru.js";
import * as copyuk from "../../locales/skills/uk.js";
import * as copyar from "../../locales/skills/ar.js";
import * as copyfa from "../../locales/skills/fa.js";
import * as copyur from "../../locales/skills/ur.js";
import * as copyhi from "../../locales/skills/hi.js";
import * as copybn from "../../locales/skills/bn.js";
import * as copyth from "../../locales/skills/th.js";
import * as copyja from "../../locales/skills/ja.js";
import * as copyko from "../../locales/skills/ko.js";
import * as copyzhCN from "../../locales/skills/zh-CN.js";
import * as copyzhTW from "../../locales/skills/zh-TW.js";
/** Skills page copy, in the same fixed key order for every locale in the admin picker.
 * Product names, /sk, SKILL.md and {name} placeholders intentionally remain literal.
 * Language quality requires review by speakers; these entries establish translation coverage.
 */
import type { AdminTranslationLocale, TranslationRow } from "../../core/i18n-types.js";

import { KEYS } from "../../locales/skills-keys.js";

const ROWS: Record<AdminTranslationLocale, TranslationRow<typeof KEYS>> = {
  "es": copyes.ROWS,
  "fr": copyfr.ROWS,
  "de": copyde.ROWS,
  "it": copyit.ROWS,
  "pt-BR": copyptBR.ROWS,
  "id": copyid.ROWS,
  "pl": copypl.ROWS,
  "tr": copytr.ROWS,
  "hu": copyhu.ROWS,
  "ru": copyru.ROWS,
  "uk": copyuk.ROWS,
  "ar": copyar.ROWS,
  "fa": copyfa.ROWS,
  "ur": copyur.ROWS,
  "hi": copyhi.ROWS,
  "bn": copybn.ROWS,
  "th": copyth.ROWS,
  "ja": copyja.ROWS,
  "ko": copyko.ROWS,
  "zh-CN": copyzhCN.ROWS,
  "zh-TW": copyzhTW.ROWS,
};

/** Fixed, feature-local dictionary assembly; no requests, user collections or per-render work. */
export const SKILLS_PAGE_DICT: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(ROWS).map(([locale, values]) => [locale, Object.fromEntries(KEYS.map((key, index) => {
    return [key, values[index]!];
  }))]),
);
