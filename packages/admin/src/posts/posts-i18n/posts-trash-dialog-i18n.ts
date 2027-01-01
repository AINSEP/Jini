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
 * @file Posts dictionary slice — the move-to-trash confirm dialog shared by `Posts.tsx` and `PostEditor.tsx`.
 *
 * The dialog composes `{t("Move")} "{title}" {t("to trash? It will disappear…")}`. In `ja`, `ko`, `tr`, `hi`, `ur`, and `bn`, the verb is embedded
 * in the trailing fragment after the quoted title (for example, `ja` has `をゴミ箱に移動しますか？…`).
 * `Move` therefore supplies a contextual prefix rather than a stray leading verb before the
 * sentence's subject. The parity test still excludes this key because the prefixes were once empty.
 *
 * A few entries exist in two `kindLabel`-specific variants (post vs. page) rather than one
 * template string with a substituted word — the English copy embeds "post"/"page" mid-sentence, and
 * Spanish grammar (gendered articles, different word order) doesn't reduce to a single-word swap the
 * way the English does.
 *
 * One of the slices the former single host `posts-i18n.ts` was split into by feature (K4i: a dictionary file
 * over 500 lines never blocks work, it is split by feature); `create-posts-dictionary.ts` composes them.
 * Every entry's text is unchanged, only regrouped by the feature that renders it.
 */
export const POSTS_TRASH_DIALOG_I18N: Record<string, Record<string, string>> = {
  "es": copyes.POSTS_TRASH_DIALOG_I18N,
  "id": copyid.POSTS_TRASH_DIALOG_I18N,
  "de": copyde.POSTS_TRASH_DIALOG_I18N,
  "zh-CN": copyzhCN.POSTS_TRASH_DIALOG_I18N,
  "zh-TW": copyzhTW.POSTS_TRASH_DIALOG_I18N,
  "pt-BR": copyptBR.POSTS_TRASH_DIALOG_I18N,
  "ru": copyru.POSTS_TRASH_DIALOG_I18N,
  "fa": copyfa.POSTS_TRASH_DIALOG_I18N,
  "ar": copyar.POSTS_TRASH_DIALOG_I18N,
  "ja": copyja.POSTS_TRASH_DIALOG_I18N,
  "ko": copyko.POSTS_TRASH_DIALOG_I18N,
  "pl": copypl.POSTS_TRASH_DIALOG_I18N,
  "hu": copyhu.POSTS_TRASH_DIALOG_I18N,
  "fr": copyfr.POSTS_TRASH_DIALOG_I18N,
  "uk": copyuk.POSTS_TRASH_DIALOG_I18N,
  "tr": copytr.POSTS_TRASH_DIALOG_I18N,
  "th": copyth.POSTS_TRASH_DIALOG_I18N,
  "it": copyit.POSTS_TRASH_DIALOG_I18N,
  "hi": copyhi.POSTS_TRASH_DIALOG_I18N,
  "ur": copyur.POSTS_TRASH_DIALOG_I18N,
  "bn": copybn.POSTS_TRASH_DIALOG_I18N,
};
