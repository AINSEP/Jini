import * as copyes from "../../locales/posts/es.js";
import * as copyid from "../../locales/posts/id.js";
import * as copyde from "../../locales/posts/de.js";
import * as copyzhCN from "../../locales/posts/zh-CN.js";
import * as copyzhTW from "../../locales/posts/zh-TW.js";
import * as copyptBR from "../../locales/posts/pt-BR.js";
import * as copyru from "../../locales/posts/ru.js";
import * as copyfa from "../../locales/posts/fa.js";
import * as copyar from "../../locales/posts/ar.js";
import * as copyja from "../../locales/posts/ja.js";
import * as copyko from "../../locales/posts/ko.js";
import * as copypl from "../../locales/posts/pl.js";
import * as copyhu from "../../locales/posts/hu.js";
import * as copyfr from "../../locales/posts/fr.js";
import * as copyuk from "../../locales/posts/uk.js";
import * as copytr from "../../locales/posts/tr.js";
import * as copyth from "../../locales/posts/th.js";
import * as copyit from "../../locales/posts/it.js";
import * as copyhi from "../../locales/posts/hi.js";
import * as copyur from "../../locales/posts/ur.js";
import * as copybn from "../../locales/posts/bn.js";
/**
 * @file Posts dictionary slice — the Posts list screen (`Posts.tsx`): header, table, empty state and the row menu (`rules.ts`'s `postRowMenuItems` labels Edit/Unpublish/…), in every locale. "Unpublish" (added 2026-09-22, replacing "Disable" — see `rules.ts`'s own header for why) reuses `features/collections/collections-i18n.ts`'s translations verbatim, the same word for the same action on a different entity type.
 *
 * One of the slices the former single host `posts-i18n.ts` was split into by feature (K4i: a dictionary file
 * over 500 lines never blocks work, it is split by feature); `create-posts-dictionary.ts` composes them.
 * Every entry's text is unchanged, only regrouped by the feature that renders it.
 */
export const POSTS_LIST_I18N: Record<string, Record<string, string>> = {
  "es": copyes.POSTS_LIST_I18N,
  "id": copyid.POSTS_LIST_I18N,
  "de": copyde.POSTS_LIST_I18N,
  "zh-CN": copyzhCN.POSTS_LIST_I18N,
  "zh-TW": copyzhTW.POSTS_LIST_I18N,
  "pt-BR": copyptBR.POSTS_LIST_I18N,
  "ru": copyru.POSTS_LIST_I18N,
  "fa": copyfa.POSTS_LIST_I18N,
  "ar": copyar.POSTS_LIST_I18N,
  "ja": copyja.POSTS_LIST_I18N,
  "ko": copyko.POSTS_LIST_I18N,
  "pl": copypl.POSTS_LIST_I18N,
  "hu": copyhu.POSTS_LIST_I18N,
  "fr": copyfr.POSTS_LIST_I18N,
  "uk": copyuk.POSTS_LIST_I18N,
  "tr": copytr.POSTS_LIST_I18N,
  "th": copyth.POSTS_LIST_I18N,
  "it": copyit.POSTS_LIST_I18N,
  "hi": copyhi.POSTS_LIST_I18N,
  "ur": copyur.POSTS_LIST_I18N,
  "bn": copybn.POSTS_LIST_I18N,
};
