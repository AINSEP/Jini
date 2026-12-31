import * as copyes from "../../../screen-copy/library/es.js";
import * as copyid from "../../../screen-copy/library/id.js";
import * as copyde from "../../../screen-copy/library/de.js";
import * as copyzhCN from "../../../screen-copy/library/zh-CN.js";
import * as copyzhTW from "../../../screen-copy/library/zh-TW.js";
import * as copyptBR from "../../../screen-copy/library/pt-BR.js";
import * as copyru from "../../../screen-copy/library/ru.js";
import * as copyfa from "../../../screen-copy/library/fa.js";
import * as copyar from "../../../screen-copy/library/ar.js";
import * as copyja from "../../../screen-copy/library/ja.js";
import * as copyko from "../../../screen-copy/library/ko.js";
import * as copypl from "../../../screen-copy/library/pl.js";
import * as copyhu from "../../../screen-copy/library/hu.js";
import * as copyfr from "../../../screen-copy/library/fr.js";
import * as copyuk from "../../../screen-copy/library/uk.js";
import * as copytr from "../../../screen-copy/library/tr.js";
import * as copyth from "../../../screen-copy/library/th.js";
import * as copyit from "../../../screen-copy/library/it.js";
import * as copyhi from "../../../screen-copy/library/hi.js";
import * as copyur from "../../../screen-copy/library/ur.js";
import * as copybn from "../../../screen-copy/library/bn.js";
/**
 * @file Translations for the Library screen: this feature's own dictionary data, not the sidebar's
 * "Library" label (that lives in the shell nav dictionary). The factory in `create-library-dictionary.ts` composes
 * it over the host's shared-words dictionary (Cancel/More/Name/Save/Saving…) and the raw English key, same as
 * every other admin `t()`. The host's untranslated-copy test checks every locale here.
 */
import type { LocaleDictionary } from "@jini-ai/core/text";

export const LIBRARY_I18N: LocaleDictionary = {
  "es": copyes.LIBRARY_I18N,
  "id": copyid.LIBRARY_I18N,
  "de": copyde.LIBRARY_I18N,
  "zh-CN": copyzhCN.LIBRARY_I18N,
  "zh-TW": copyzhTW.LIBRARY_I18N,
  "pt-BR": copyptBR.LIBRARY_I18N,
  "ru": copyru.LIBRARY_I18N,
  "fa": copyfa.LIBRARY_I18N,
  "ar": copyar.LIBRARY_I18N,
  "ja": copyja.LIBRARY_I18N,
  "ko": copyko.LIBRARY_I18N,
  "pl": copypl.LIBRARY_I18N,
  "hu": copyhu.LIBRARY_I18N,
  "fr": copyfr.LIBRARY_I18N,
  "uk": copyuk.LIBRARY_I18N,
  "tr": copytr.LIBRARY_I18N,
  "th": copyth.LIBRARY_I18N,
  "it": copyit.LIBRARY_I18N,
  "hi": copyhi.LIBRARY_I18N,
  "ur": copyur.LIBRARY_I18N,
  "bn": copybn.LIBRARY_I18N,
};
