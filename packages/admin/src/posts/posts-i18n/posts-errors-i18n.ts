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
 * @file Posts dictionary slice — the load/list/lifecycle failure lines the posts hooks surface (`use-posts.hooks.ts`, `use-post-editor.hooks.ts`), in every locale — plus the editor's load-failure line and its refusal to save a body that has not loaded yet (client report 2026-11-21; keys are `POST_LOAD_FAILED`/`POST_NOT_LOADED_SAVE_REFUSED` in `hooks/post-editor-messages.ts`).
 *
 * One of the slices the former single host `posts-i18n.ts` was split into by feature (K4i: a dictionary file
 * over 500 lines never blocks work, it is split by feature); `create-posts-dictionary.ts` composes them.
 * Every entry's text is unchanged, only regrouped by the feature that renders it.
 */
export const POSTS_ERRORS_I18N: Record<string, Record<string, string>> = {
  "es": copyes.POSTS_ERRORS_I18N,
  "id": copyid.POSTS_ERRORS_I18N,
  "de": copyde.POSTS_ERRORS_I18N,
  "zh-CN": copyzhCN.POSTS_ERRORS_I18N,
  "zh-TW": copyzhTW.POSTS_ERRORS_I18N,
  "pt-BR": copyptBR.POSTS_ERRORS_I18N,
  "ru": copyru.POSTS_ERRORS_I18N,
  "fa": copyfa.POSTS_ERRORS_I18N,
  "ar": copyar.POSTS_ERRORS_I18N,
  "ja": copyja.POSTS_ERRORS_I18N,
  "ko": copyko.POSTS_ERRORS_I18N,
  "pl": copypl.POSTS_ERRORS_I18N,
  "hu": copyhu.POSTS_ERRORS_I18N,
  "fr": copyfr.POSTS_ERRORS_I18N,
  "uk": copyuk.POSTS_ERRORS_I18N,
  "tr": copytr.POSTS_ERRORS_I18N,
  "th": copyth.POSTS_ERRORS_I18N,
  "it": copyit.POSTS_ERRORS_I18N,
  "hi": copyhi.POSTS_ERRORS_I18N,
  "ur": copyur.POSTS_ERRORS_I18N,
  "bn": copybn.POSTS_ERRORS_I18N,
};
