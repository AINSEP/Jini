import * as copyes from "../../screen-copy/settings/es.js";
import * as copyid from "../../screen-copy/settings/id.js";
import * as copyde from "../../screen-copy/settings/de.js";
import * as copyzhCN from "../../screen-copy/settings/zh-CN.js";
import * as copyzhTW from "../../screen-copy/settings/zh-TW.js";
import * as copyptBR from "../../screen-copy/settings/pt-BR.js";
import * as copyru from "../../screen-copy/settings/ru.js";
import * as copyfa from "../../screen-copy/settings/fa.js";
import * as copyar from "../../screen-copy/settings/ar.js";
import * as copyja from "../../screen-copy/settings/ja.js";
import * as copyko from "../../screen-copy/settings/ko.js";
import * as copypl from "../../screen-copy/settings/pl.js";
import * as copyhu from "../../screen-copy/settings/hu.js";
import * as copyfr from "../../screen-copy/settings/fr.js";
import * as copyuk from "../../screen-copy/settings/uk.js";
import * as copytr from "../../screen-copy/settings/tr.js";
import * as copyth from "../../screen-copy/settings/th.js";
import * as copyit from "../../screen-copy/settings/it.js";
import * as copyhi from "../../screen-copy/settings/hi.js";
import * as copyur from "../../screen-copy/settings/ur.js";
import * as copybn from "../../screen-copy/settings/bn.js";
import { ADMIN_COMMON_I18N } from "../../core/i18n-common.js";

import { createDictionaryTranslator } from '@jini-ai/core/text';
/** Settings-shell copy that belongs to the host rather than the upstream dialog package. */
const SETTINGS_DICT: Record<string, Record<string, string>> = {
  "es": copyes.SETTINGS_DICT,
  "id": copyid.SETTINGS_DICT,
  "de": copyde.SETTINGS_DICT,
  "zh-CN": copyzhCN.SETTINGS_DICT,
  "zh-TW": copyzhTW.SETTINGS_DICT,
  "pt-BR": copyptBR.SETTINGS_DICT,
  "ru": copyru.SETTINGS_DICT,
  "fa": copyfa.SETTINGS_DICT,
  "ar": copyar.SETTINGS_DICT,
  "ja": copyja.SETTINGS_DICT,
  "ko": copyko.SETTINGS_DICT,
  "pl": copypl.SETTINGS_DICT,
  "hu": copyhu.SETTINGS_DICT,
  "fr": copyfr.SETTINGS_DICT,
  "uk": copyuk.SETTINGS_DICT,
  "tr": copytr.SETTINGS_DICT,
  "th": copyth.SETTINGS_DICT,
  "it": copyit.SETTINGS_DICT,
  "hi": copyhi.SETTINGS_DICT,
  "ur": copyur.SETTINGS_DICT,
  "bn": copybn.SETTINGS_DICT,
};

export const t = createDictionaryTranslator({ featureDictionary: SETTINGS_DICT }, { commonDictionary: ADMIN_COMMON_I18N });
