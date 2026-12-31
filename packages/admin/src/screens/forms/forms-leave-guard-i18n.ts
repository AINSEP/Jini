import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyes } from "../../screen-copy/forms/es.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyid } from "../../screen-copy/forms/id.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyde } from "../../screen-copy/forms/de.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyzhCN } from "../../screen-copy/forms/zh-CN.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyzhTW } from "../../screen-copy/forms/zh-TW.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyptBR } from "../../screen-copy/forms/pt-BR.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyru } from "../../screen-copy/forms/ru.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyfa } from "../../screen-copy/forms/fa.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyar } from "../../screen-copy/forms/ar.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyja } from "../../screen-copy/forms/ja.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyko } from "../../screen-copy/forms/ko.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copypl } from "../../screen-copy/forms/pl.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyhu } from "../../screen-copy/forms/hu.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyfr } from "../../screen-copy/forms/fr.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyuk } from "../../screen-copy/forms/uk.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copytr } from "../../screen-copy/forms/tr.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyth } from "../../screen-copy/forms/th.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyit } from "../../screen-copy/forms/it.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyhi } from "../../screen-copy/forms/hi.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copyur } from "../../screen-copy/forms/ur.js";
import { FORMS_LEAVE_GUARD_TRANSLATIONS as copybn } from "../../screen-copy/forms/bn.js";
/**
 * @file Translations for the form editor's unsaved-changes modal and the field dialog's
 * "CSS classes" ⓘ tip (Chrome check, 2026-10-11), merged into `FORMS_DICT` by `forms-i18n.ts`.
 * Same index-aligned layout as `forms-field-settings-i18n.ts`; its test pins the lengths.
 */
import { indexAlignedTranslations } from "./index-aligned-translations.js";
import { FORMS_LEAVE_GUARD_KEYS } from "../../screen-copy/forms/keys.js";
export { FORMS_LEAVE_GUARD_KEYS };

export const FORMS_LEAVE_GUARD_TRANSLATIONS: Record<string, readonly string[]> = {
  "es": copyes,
  "id": copyid,
  "de": copyde,
  "zh-CN": copyzhCN,
  "zh-TW": copyzhTW,
  "pt-BR": copyptBR,
  "ru": copyru,
  "fa": copyfa,
  "ar": copyar,
  "ja": copyja,
  "ko": copyko,
  "pl": copypl,
  "hu": copyhu,
  "fr": copyfr,
  "uk": copyuk,
  "tr": copytr,
  "th": copyth,
  "it": copyit,
  "hi": copyhi,
  "ur": copyur,
  "bn": copybn,
};

/** `{ locale: { key: translation } }`, built from the two lists above. */
export const FORMS_LEAVE_GUARD_I18N: Record<string, Record<string, string>> = indexAlignedTranslations({ keys: FORMS_LEAVE_GUARD_KEYS, translations: FORMS_LEAVE_GUARD_TRANSLATIONS });
