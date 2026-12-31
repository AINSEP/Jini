import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyes } from "../../screen-copy/forms/es.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyid } from "../../screen-copy/forms/id.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyde } from "../../screen-copy/forms/de.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyzhCN } from "../../screen-copy/forms/zh-CN.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyzhTW } from "../../screen-copy/forms/zh-TW.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyptBR } from "../../screen-copy/forms/pt-BR.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyru } from "../../screen-copy/forms/ru.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyfa } from "../../screen-copy/forms/fa.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyar } from "../../screen-copy/forms/ar.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyja } from "../../screen-copy/forms/ja.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyko } from "../../screen-copy/forms/ko.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copypl } from "../../screen-copy/forms/pl.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyhu } from "../../screen-copy/forms/hu.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyfr } from "../../screen-copy/forms/fr.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyuk } from "../../screen-copy/forms/uk.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copytr } from "../../screen-copy/forms/tr.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyth } from "../../screen-copy/forms/th.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyit } from "../../screen-copy/forms/it.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyhi } from "../../screen-copy/forms/hi.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copyur } from "../../screen-copy/forms/ur.js";
import { FORMS_PROVIDER_SETTINGS_TRANSLATIONS as copybn } from "../../screen-copy/forms/bn.js";
/**
 * @file Translations for the form editor's "Where answers go" notes, the built-in provider's two
 * sentences and the spam-protection note, merged by `create-forms-dictionary.ts`.
 * Same index-aligned layout as `forms-leave-guard-i18n.ts`.
 */
import { indexAlignedTranslations } from "./index-aligned-translations.js";

import { FORMS_PROVIDER_SETTINGS_KEYS } from "../../screen-copy/forms/keys.js";
export { FORMS_PROVIDER_SETTINGS_KEYS };

export const FORMS_PROVIDER_SETTINGS_TRANSLATIONS: Record<string, readonly string[]> = {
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

export const FORMS_PROVIDER_SETTINGS_I18N = indexAlignedTranslations({
  keys: FORMS_PROVIDER_SETTINGS_KEYS,
  translations: FORMS_PROVIDER_SETTINGS_TRANSLATIONS,
});
