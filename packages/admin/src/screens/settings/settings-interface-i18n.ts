import * as copyes from "../../screen-copy/settingsInterface/es.js";
import * as copyid from "../../screen-copy/settingsInterface/id.js";
import * as copyde from "../../screen-copy/settingsInterface/de.js";
import * as copyzhCN from "../../screen-copy/settingsInterface/zh-CN.js";
import * as copyzhTW from "../../screen-copy/settingsInterface/zh-TW.js";
import * as copyptBR from "../../screen-copy/settingsInterface/pt-BR.js";
import * as copyru from "../../screen-copy/settingsInterface/ru.js";
import * as copyfa from "../../screen-copy/settingsInterface/fa.js";
import * as copyar from "../../screen-copy/settingsInterface/ar.js";
import * as copyja from "../../screen-copy/settingsInterface/ja.js";
import * as copyko from "../../screen-copy/settingsInterface/ko.js";
import * as copypl from "../../screen-copy/settingsInterface/pl.js";
import * as copyhu from "../../screen-copy/settingsInterface/hu.js";
import * as copyfr from "../../screen-copy/settingsInterface/fr.js";
import * as copyuk from "../../screen-copy/settingsInterface/uk.js";
import * as copytr from "../../screen-copy/settingsInterface/tr.js";
import * as copyth from "../../screen-copy/settingsInterface/th.js";
import * as copyit from "../../screen-copy/settingsInterface/it.js";
import * as copyhi from "../../screen-copy/settingsInterface/hi.js";
import * as copyur from "../../screen-copy/settingsInterface/ur.js";
import * as copybn from "../../screen-copy/settingsInterface/bn.js";
import { ADMIN_COMMON_I18N } from "../../core/i18n-common.js";

import { createDictionaryTranslator } from '@jini-ai/core/text';
/** Settings → User Interface copy (owner, 2026-10-06; tab wrapping 2026-10-07), across the same 21 admin locales as `settings-i18n.ts`. */
const INTERFACE_DICT: Record<string, Record<string, string>> = {
  "es": copyes.INTERFACE_DICT,
  "id": copyid.INTERFACE_DICT,
  "de": copyde.INTERFACE_DICT,
  "zh-CN": copyzhCN.INTERFACE_DICT,
  "zh-TW": copyzhTW.INTERFACE_DICT,
  "pt-BR": copyptBR.INTERFACE_DICT,
  "ru": copyru.INTERFACE_DICT,
  "fa": copyfa.INTERFACE_DICT,
  "ar": copyar.INTERFACE_DICT,
  "ja": copyja.INTERFACE_DICT,
  "ko": copyko.INTERFACE_DICT,
  "pl": copypl.INTERFACE_DICT,
  "hu": copyhu.INTERFACE_DICT,
  "fr": copyfr.INTERFACE_DICT,
  "uk": copyuk.INTERFACE_DICT,
  "tr": copytr.INTERFACE_DICT,
  "th": copyth.INTERFACE_DICT,
  "it": copyit.INTERFACE_DICT,
  "hi": copyhi.INTERFACE_DICT,
  "ur": copyur.INTERFACE_DICT,
  "bn": copybn.INTERFACE_DICT,
};

export const t = createDictionaryTranslator({ featureDictionary: INTERFACE_DICT }, { commonDictionary: ADMIN_COMMON_I18N });
