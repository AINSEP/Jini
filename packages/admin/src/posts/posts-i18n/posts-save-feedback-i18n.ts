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
 * @file Posts dictionary slice — what the post editor says after a save/publish: the version-stamped success lines, the "nothing changed" confirm dialog, the outside-edit notice, the autosave-recovery buttons and the generic save/publish failure words, in every locale.
 *
 * `Scheduled for {time} · version {version}` is the post editor's "Publish" success message when the post's time is still ahead (2026-10-05) —
 * see `formatSaveSuccessMessage` in `use-post-editor.hooks.ts`. Every locale, so the key-parity test holds.
 * `POSTS_DICT` had no exported `t` at all before the original fix — see `create-posts-dictionary.ts`.
 *
 * One of the slices the former single host `posts-i18n.ts` was split into by feature (K4i: a dictionary file
 * over 500 lines never blocks work, it is split by feature); `create-posts-dictionary.ts` composes them.
 * Every entry's text is unchanged, only regrouped by the feature that renders it.
 */
export const POSTS_SAVE_FEEDBACK_I18N: Record<string, Record<string, string>> = {
  "es": copyes.POSTS_SAVE_FEEDBACK_I18N,
  "id": copyid.POSTS_SAVE_FEEDBACK_I18N,
  "de": copyde.POSTS_SAVE_FEEDBACK_I18N,
  "zh-CN": copyzhCN.POSTS_SAVE_FEEDBACK_I18N,
  "zh-TW": copyzhTW.POSTS_SAVE_FEEDBACK_I18N,
  "pt-BR": copyptBR.POSTS_SAVE_FEEDBACK_I18N,
  "ru": copyru.POSTS_SAVE_FEEDBACK_I18N,
  "fa": copyfa.POSTS_SAVE_FEEDBACK_I18N,
  "ar": copyar.POSTS_SAVE_FEEDBACK_I18N,
  "ja": copyja.POSTS_SAVE_FEEDBACK_I18N,
  "ko": copyko.POSTS_SAVE_FEEDBACK_I18N,
  "pl": copypl.POSTS_SAVE_FEEDBACK_I18N,
  "hu": copyhu.POSTS_SAVE_FEEDBACK_I18N,
  "fr": copyfr.POSTS_SAVE_FEEDBACK_I18N,
  "uk": copyuk.POSTS_SAVE_FEEDBACK_I18N,
  "tr": copytr.POSTS_SAVE_FEEDBACK_I18N,
  "th": copyth.POSTS_SAVE_FEEDBACK_I18N,
  "it": copyit.POSTS_SAVE_FEEDBACK_I18N,
  "hi": copyhi.POSTS_SAVE_FEEDBACK_I18N,
  "ur": copyur.POSTS_SAVE_FEEDBACK_I18N,
  "bn": copybn.POSTS_SAVE_FEEDBACK_I18N,
};
