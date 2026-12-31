import * as copyes from "../locales/common/es.js";
import * as copyde from "../locales/common/de.js";
import * as copyit from "../locales/common/it.js";
import * as copyzhCN from "../locales/common/zh-CN.js";
import * as copyzhTW from "../locales/common/zh-TW.js";
import * as copyar from "../locales/common/ar.js";
import * as copyfa from "../locales/common/fa.js";
import * as copyru from "../locales/common/ru.js";
import * as copyja from "../locales/common/ja.js";
import * as copyid from "../locales/common/id.js";
import * as copyptBR from "../locales/common/pt-BR.js";
import * as copyko from "../locales/common/ko.js";
import * as copypl from "../locales/common/pl.js";
import * as copyhu from "../locales/common/hu.js";
import * as copyfr from "../locales/common/fr.js";
import * as copyuk from "../locales/common/uk.js";
import * as copytr from "../locales/common/tr.js";
import * as copyth from "../locales/common/th.js";
import * as copyhi from "../locales/common/hi.js";
import * as copyur from "../locales/common/ur.js";
import * as copybn from "../locales/common/bn.js";
/**
 * @file The base block of `ADMIN_COMMON_I18N` (`./i18n-common.ts`): the cross-feature UI-chrome words
 * (Save, Cancel, Delete, …) per locale. It lives in its own module only to keep each file under the
 * size gate's 500-line limit; the dictionary's rationale and its assembly order stay in
 * `./i18n-common.ts`, which is the one public entry (`@jini-ai/admin/core/i18n-common`).
 */
export const BASE_COMMON_I18N = {
  "es": copyes.BASE_COMMON_I18N,
  "de": copyde.BASE_COMMON_I18N,
  "it": copyit.BASE_COMMON_I18N,
  "zh-CN": copyzhCN.BASE_COMMON_I18N,
  "zh-TW": copyzhTW.BASE_COMMON_I18N,
  "ar": copyar.BASE_COMMON_I18N,
  "fa": copyfa.BASE_COMMON_I18N,
  "ru": copyru.BASE_COMMON_I18N,
  "ja": copyja.BASE_COMMON_I18N,
  "id": copyid.BASE_COMMON_I18N,
  "pt-BR": copyptBR.BASE_COMMON_I18N,
  "ko": copyko.BASE_COMMON_I18N,
  "pl": copypl.BASE_COMMON_I18N,
  "hu": copyhu.BASE_COMMON_I18N,
  "fr": copyfr.BASE_COMMON_I18N,
  "uk": copyuk.BASE_COMMON_I18N,
  "tr": copytr.BASE_COMMON_I18N,
  "th": copyth.BASE_COMMON_I18N,
  "hi": copyhi.BASE_COMMON_I18N,
  "ur": copyur.BASE_COMMON_I18N,
  "bn": copybn.BASE_COMMON_I18N,
} satisfies Record<string, Record<string, string>>;
