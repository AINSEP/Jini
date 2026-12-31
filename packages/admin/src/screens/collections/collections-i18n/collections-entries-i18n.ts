import * as copyes from "../../../screen-copy/collections/es.js";
import * as copyid from "../../../screen-copy/collections/id.js";
import * as copyde from "../../../screen-copy/collections/de.js";
import * as copyzhCN from "../../../screen-copy/collections/zh-CN.js";
import * as copyzhTW from "../../../screen-copy/collections/zh-TW.js";
import * as copyptBR from "../../../screen-copy/collections/pt-BR.js";
import * as copyru from "../../../screen-copy/collections/ru.js";
import * as copyfa from "../../../screen-copy/collections/fa.js";
import * as copyar from "../../../screen-copy/collections/ar.js";
import * as copyja from "../../../screen-copy/collections/ja.js";
import * as copyko from "../../../screen-copy/collections/ko.js";
import * as copypl from "../../../screen-copy/collections/pl.js";
import * as copyhu from "../../../screen-copy/collections/hu.js";
import * as copyfr from "../../../screen-copy/collections/fr.js";
import * as copyuk from "../../../screen-copy/collections/uk.js";
import * as copytr from "../../../screen-copy/collections/tr.js";
import * as copyth from "../../../screen-copy/collections/th.js";
import * as copyit from "../../../screen-copy/collections/it.js";
import * as copyhi from "../../../screen-copy/collections/hi.js";
import * as copyur from "../../../screen-copy/collections/ur.js";
import * as copybn from "../../../screen-copy/collections/bn.js";
/**
 * @file Collections screens dictionary slice — the per-type entry list (`CollectionEntries.tsx`) and the entry editor (`CollectionEntryEditor.tsx`), in every locale. One of the slices the former single
 * host `collections-i18n.ts` was split into by screen area (K4i); `create-collections-dictionary.ts` composes them
 * (entries and their why-comments are unchanged, just regrouped).
 */
export const COLLECTIONS_ENTRIES_I18N: Record<string, Record<string, string>> = {
  "es": copyes.COLLECTIONS_ENTRIES_I18N,
  "id": copyid.COLLECTIONS_ENTRIES_I18N,
  "de": copyde.COLLECTIONS_ENTRIES_I18N,
  "zh-CN": copyzhCN.COLLECTIONS_ENTRIES_I18N,
  "zh-TW": copyzhTW.COLLECTIONS_ENTRIES_I18N,
  "pt-BR": copyptBR.COLLECTIONS_ENTRIES_I18N,
  "ru": copyru.COLLECTIONS_ENTRIES_I18N,
  "fa": copyfa.COLLECTIONS_ENTRIES_I18N,
  "ar": copyar.COLLECTIONS_ENTRIES_I18N,
  "ja": copyja.COLLECTIONS_ENTRIES_I18N,
  "ko": copyko.COLLECTIONS_ENTRIES_I18N,
  "pl": copypl.COLLECTIONS_ENTRIES_I18N,
  "hu": copyhu.COLLECTIONS_ENTRIES_I18N,
  "fr": copyfr.COLLECTIONS_ENTRIES_I18N,
  "uk": copyuk.COLLECTIONS_ENTRIES_I18N,
  "tr": copytr.COLLECTIONS_ENTRIES_I18N,
  "th": copyth.COLLECTIONS_ENTRIES_I18N,
  "it": copyit.COLLECTIONS_ENTRIES_I18N,
  "hi": copyhi.COLLECTIONS_ENTRIES_I18N,
  "ur": copyur.COLLECTIONS_ENTRIES_I18N,
  "bn": copybn.COLLECTIONS_ENTRIES_I18N,
};
