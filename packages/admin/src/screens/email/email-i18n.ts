import * as copyes from "../../screen-copy/email/es.js";
import * as copyid from "../../screen-copy/email/id.js";
import * as copyde from "../../screen-copy/email/de.js";
import * as copyzhCN from "../../screen-copy/email/zh-CN.js";
import * as copyzhTW from "../../screen-copy/email/zh-TW.js";
import * as copyptBR from "../../screen-copy/email/pt-BR.js";
import * as copyru from "../../screen-copy/email/ru.js";
import * as copyfa from "../../screen-copy/email/fa.js";
import * as copyar from "../../screen-copy/email/ar.js";
import * as copyja from "../../screen-copy/email/ja.js";
import * as copyko from "../../screen-copy/email/ko.js";
import { EMAIL_TABS_DICT } from "./email-tabs-i18n.js";
import { ADMIN_COMMON_I18N as COMMON_I18N } from "../../core/i18n-common.js";
import { EMAIL_DICT_MORE_LOCALES } from "./email-i18n-locales.js";

import { createDictionaryTranslator, mergeLocaleOverlays } from '@jini-ai/core/text';
/**
 * @file Dictionary for the Email screen. English copy is the key (this app's convention); a missing
 * locale/key falls through to `COMMON_I18N` (which carries "Status") and then to the English key.
 * Same 21 locales as every other feature dictionary here. The nav label "Email" lives in
 * `lib/admin-nav-i18n.ts`; the banner's copy lives in `app-i18n.ts`.
 */
const BASE_EMAIL_DICT: Record<string, Record<string, string>> = {
  "es": copyes.BASE_EMAIL_DICT,
  "id": copyid.BASE_EMAIL_DICT,
  "de": copyde.BASE_EMAIL_DICT,
  "zh-CN": copyzhCN.BASE_EMAIL_DICT,
  "zh-TW": copyzhTW.BASE_EMAIL_DICT,
  "pt-BR": copyptBR.BASE_EMAIL_DICT,
  "ru": copyru.BASE_EMAIL_DICT,
  "fa": copyfa.BASE_EMAIL_DICT,
  "ar": copyar.BASE_EMAIL_DICT,
  "ja": copyja.BASE_EMAIL_DICT,
  "ko": copyko.BASE_EMAIL_DICT,

  // The remaining locales live in `email-i18n-locales.ts` (split for file size only; same dictionary).
  ...EMAIL_DICT_MORE_LOCALES,
};

export const EMAIL_DICT: Record<string, Record<string, string>> = mergeLocaleOverlays({ base: BASE_EMAIL_DICT }, { overlays: [EMAIL_TABS_DICT] });

export const t = createDictionaryTranslator({ featureDictionary: EMAIL_DICT }, { commonDictionary: COMMON_I18N });
