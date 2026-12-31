import * as copyes from "../../../screen-copy/menus/es.js";
import * as copyid from "../../../screen-copy/menus/id.js";
import * as copyde from "../../../screen-copy/menus/de.js";
import * as copyzhCN from "../../../screen-copy/menus/zh-CN.js";
import * as copyzhTW from "../../../screen-copy/menus/zh-TW.js";
import * as copyptBR from "../../../screen-copy/menus/pt-BR.js";
import * as copyru from "../../../screen-copy/menus/ru.js";
import * as copyfa from "../../../screen-copy/menus/fa.js";
import * as copyar from "../../../screen-copy/menus/ar.js";
import * as copyja from "../../../screen-copy/menus/ja.js";
import * as copyko from "../../../screen-copy/menus/ko.js";
import * as copypl from "../../../screen-copy/menus/pl.js";
import * as copyhu from "../../../screen-copy/menus/hu.js";
import * as copyfr from "../../../screen-copy/menus/fr.js";
import * as copyuk from "../../../screen-copy/menus/uk.js";
import * as copytr from "../../../screen-copy/menus/tr.js";
import * as copyth from "../../../screen-copy/menus/th.js";
import * as copyit from "../../../screen-copy/menus/it.js";
import * as copyhi from "../../../screen-copy/menus/hi.js";
import * as copyur from "../../../screen-copy/menus/ur.js";
import * as copybn from "../../../screen-copy/menus/bn.js";
/**
 * @file Menus dictionary slice — the page-link item type's three labels, in every locale. One of the slices the former
 * single host `menus-i18n.ts` was split into (K4i); `create-menus-dictionary.ts` composes it. The compact
 * `PAGE_LINK_COPY` table is kept as authored and expanded into dictionary entries below, exactly as the host
 * file's trailing loop did.
 */
/** Page references reuse entryRef; these labels expose pages by title rather than their ids. */
const PAGE_LINK_COPY: Record<string, readonly [string, string, string]> = {
  "es": copyes.PAGE_LINK_COPY,
  "id": copyid.PAGE_LINK_COPY,
  "de": copyde.PAGE_LINK_COPY,
  "zh-CN": copyzhCN.PAGE_LINK_COPY,
  "zh-TW": copyzhTW.PAGE_LINK_COPY,
  "pt-BR": copyptBR.PAGE_LINK_COPY,
  "ru": copyru.PAGE_LINK_COPY,
  "fa": copyfa.PAGE_LINK_COPY,
  "ar": copyar.PAGE_LINK_COPY,
  "ja": copyja.PAGE_LINK_COPY,
  "ko": copyko.PAGE_LINK_COPY,
  "pl": copypl.PAGE_LINK_COPY,
  "hu": copyhu.PAGE_LINK_COPY,
  "fr": copyfr.PAGE_LINK_COPY,
  "uk": copyuk.PAGE_LINK_COPY,
  "tr": copytr.PAGE_LINK_COPY,
  "th": copyth.PAGE_LINK_COPY,
  "it": copyit.PAGE_LINK_COPY,
  "hi": copyhi.PAGE_LINK_COPY,
  "ur": copyur.PAGE_LINK_COPY,
  "bn": copybn.PAGE_LINK_COPY,
};
export const MENUS_PAGE_LINK_I18N: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(PAGE_LINK_COPY).map(([locale, [page, choosePage, unpublished]]) => [
    locale,
    { "Page": page, "Choose a page…": choosePage, "Page not published": unpublished },
  ]),
);
