import * as copyes from "../../../screen-copy/taxonomy/es.js";
import * as copyid from "../../../screen-copy/taxonomy/id.js";
import * as copyde from "../../../screen-copy/taxonomy/de.js";
import * as copyzhCN from "../../../screen-copy/taxonomy/zh-CN.js";
import * as copyzhTW from "../../../screen-copy/taxonomy/zh-TW.js";
import * as copyptBR from "../../../screen-copy/taxonomy/pt-BR.js";
import * as copyru from "../../../screen-copy/taxonomy/ru.js";
import * as copyfa from "../../../screen-copy/taxonomy/fa.js";
import * as copyar from "../../../screen-copy/taxonomy/ar.js";
import * as copyja from "../../../screen-copy/taxonomy/ja.js";
import * as copyko from "../../../screen-copy/taxonomy/ko.js";
import * as copypl from "../../../screen-copy/taxonomy/pl.js";
import * as copyhu from "../../../screen-copy/taxonomy/hu.js";
import * as copyfr from "../../../screen-copy/taxonomy/fr.js";
import * as copyuk from "../../../screen-copy/taxonomy/uk.js";
import * as copytr from "../../../screen-copy/taxonomy/tr.js";
import * as copyth from "../../../screen-copy/taxonomy/th.js";
import * as copyit from "../../../screen-copy/taxonomy/it.js";
import * as copyhi from "../../../screen-copy/taxonomy/hi.js";
import * as copyur from "../../../screen-copy/taxonomy/ur.js";
import * as copybn from "../../../screen-copy/taxonomy/bn.js";
/**
 * @file Categories & Tags screen dictionary slice — the Categories & Tags box the post, page and collection-entry editors mount (`TermPicker.tsx`), in every locale. Merged over the main slices by
 * `create-taxonomy-dictionary.ts`, so an entry here wins on a key collision.
 */
// 2026-09-26: the Categories & Tags box the post, page and collection-entry editors mount
// (`TermPicker.tsx`, `hooks/use-term-picker.hooks.ts`) — its copy, in all 21 locales. Moved here
// from `collections-i18n.ts` when the box became shared; "Categories & Tags", "No terms yet." and
// "Saving…" are already in this dictionary's other slices.
export const TAXONOMY_TERM_PICKER_I18N: Record<string, Record<string, string>> = {
  "es": copyes.TAXONOMY_TERM_PICKER_I18N,
  "id": copyid.TAXONOMY_TERM_PICKER_I18N,
  "de": copyde.TAXONOMY_TERM_PICKER_I18N,
  "zh-CN": copyzhCN.TAXONOMY_TERM_PICKER_I18N,
  "zh-TW": copyzhTW.TAXONOMY_TERM_PICKER_I18N,
  "pt-BR": copyptBR.TAXONOMY_TERM_PICKER_I18N,
  "ru": copyru.TAXONOMY_TERM_PICKER_I18N,
  "fa": copyfa.TAXONOMY_TERM_PICKER_I18N,
  "ar": copyar.TAXONOMY_TERM_PICKER_I18N,
  "ja": copyja.TAXONOMY_TERM_PICKER_I18N,
  "ko": copyko.TAXONOMY_TERM_PICKER_I18N,
  "pl": copypl.TAXONOMY_TERM_PICKER_I18N,
  "hu": copyhu.TAXONOMY_TERM_PICKER_I18N,
  "fr": copyfr.TAXONOMY_TERM_PICKER_I18N,
  "uk": copyuk.TAXONOMY_TERM_PICKER_I18N,
  "tr": copytr.TAXONOMY_TERM_PICKER_I18N,
  "th": copyth.TAXONOMY_TERM_PICKER_I18N,
  "it": copyit.TAXONOMY_TERM_PICKER_I18N,
  "hi": copyhi.TAXONOMY_TERM_PICKER_I18N,
  "ur": copyur.TAXONOMY_TERM_PICKER_I18N,
  "bn": copybn.TAXONOMY_TERM_PICKER_I18N,
};
// 2026-09-26: the box's own add input (`TermPicker.tsx`) — type a name to tick or create a term.
// "Term name", "+ Add term", "Add term" and "Failed to create term" are the Categories & Tags
// screen's own strings above, reused as-is.
export const TAXONOMY_TERM_PICKER_ADD_I18N: Record<string, Record<string, string>> = {
  "es": copyes.TAXONOMY_TERM_PICKER_ADD_I18N,
  "id": copyid.TAXONOMY_TERM_PICKER_ADD_I18N,
  "de": copyde.TAXONOMY_TERM_PICKER_ADD_I18N,
  "zh-CN": copyzhCN.TAXONOMY_TERM_PICKER_ADD_I18N,
  "zh-TW": copyzhTW.TAXONOMY_TERM_PICKER_ADD_I18N,
  "pt-BR": copyptBR.TAXONOMY_TERM_PICKER_ADD_I18N,
  "ru": copyru.TAXONOMY_TERM_PICKER_ADD_I18N,
  "fa": copyfa.TAXONOMY_TERM_PICKER_ADD_I18N,
  "ar": copyar.TAXONOMY_TERM_PICKER_ADD_I18N,
  "ja": copyja.TAXONOMY_TERM_PICKER_ADD_I18N,
  "ko": copyko.TAXONOMY_TERM_PICKER_ADD_I18N,
  "pl": copypl.TAXONOMY_TERM_PICKER_ADD_I18N,
  "hu": copyhu.TAXONOMY_TERM_PICKER_ADD_I18N,
  "fr": copyfr.TAXONOMY_TERM_PICKER_ADD_I18N,
  "uk": copyuk.TAXONOMY_TERM_PICKER_ADD_I18N,
  "tr": copytr.TAXONOMY_TERM_PICKER_ADD_I18N,
  "th": copyth.TAXONOMY_TERM_PICKER_ADD_I18N,
  "it": copyit.TAXONOMY_TERM_PICKER_ADD_I18N,
  "hi": copyhi.TAXONOMY_TERM_PICKER_ADD_I18N,
  "ur": copyur.TAXONOMY_TERM_PICKER_ADD_I18N,
  "bn": copybn.TAXONOMY_TERM_PICKER_ADD_I18N,
};
// 2026-10-22: a long row of the box folds behind "See more" / "Show less", with a search box once
// a taxonomy has more than 100 terms (`TermPicker.tsx`'s `TermChecklist`).
export const TAXONOMY_TERM_PICKER_REVEAL_I18N: Record<string, Record<string, string>> = {
  "es": copyes.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "id": copyid.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "de": copyde.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "zh-CN": copyzhCN.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "zh-TW": copyzhTW.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "pt-BR": copyptBR.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "ru": copyru.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "fa": copyfa.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "ar": copyar.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "ja": copyja.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "ko": copyko.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "pl": copypl.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "hu": copyhu.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "fr": copyfr.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "uk": copyuk.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "tr": copytr.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "th": copyth.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "it": copyit.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "hi": copyhi.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "ur": copyur.TAXONOMY_TERM_PICKER_REVEAL_I18N,
  "bn": copybn.TAXONOMY_TERM_PICKER_REVEAL_I18N,
};
