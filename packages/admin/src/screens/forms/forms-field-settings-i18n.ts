import { FIELD_SETTINGS_TRANSLATIONS as copyes } from "../../screen-copy/forms/es.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyptBR } from "../../screen-copy/forms/pt-BR.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyfr } from "../../screen-copy/forms/fr.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyde } from "../../screen-copy/forms/de.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyit } from "../../screen-copy/forms/it.js";
import { FIELD_SETTINGS_TRANSLATIONS as copypl } from "../../screen-copy/forms/pl.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyhu } from "../../screen-copy/forms/hu.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyru } from "../../screen-copy/forms/ru.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyuk } from "../../screen-copy/forms/uk.js";
import { FIELD_SETTINGS_TRANSLATIONS as copytr } from "../../screen-copy/forms/tr.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyid } from "../../screen-copy/forms/id.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyth } from "../../screen-copy/forms/th.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyja } from "../../screen-copy/forms/ja.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyko } from "../../screen-copy/forms/ko.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyzhCN } from "../../screen-copy/forms/zh-CN.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyzhTW } from "../../screen-copy/forms/zh-TW.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyar } from "../../screen-copy/forms/ar.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyfa } from "../../screen-copy/forms/fa.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyur } from "../../screen-copy/forms/ur.js";
import { FIELD_SETTINGS_TRANSLATIONS as copyhi } from "../../screen-copy/forms/hi.js";
import { FIELD_SETTINGS_TRANSLATIONS as copybn } from "../../screen-copy/forms/bn.js";
/**
 * @file Translations for the Forms field builder's settings (every registry field type: type names,
 * the settings dialog, option rows and its validation messages), merged into `FORMS_DICT`.
 *
 * Stored as one ordered key list plus one same-order translation list per locale, because 65 keys
 * repeated across 21 locales would triple the file. `forms-field-settings-i18n.unit.test.ts` pins
 * every list to the key count and checks each `{n}`/`{name}` placeholder survives, so a dropped or
 * shifted entry fails a test instead of mislabelling a control.
 */
import { indexAlignedTranslations } from "./index-aligned-translations.js";
import { FIELD_SETTINGS_KEYS } from "../../screen-copy/forms/keys.js";
export { FIELD_SETTINGS_KEYS };

/** Per-locale translations, index-aligned with {@link FIELD_SETTINGS_KEYS}. */
export const FIELD_SETTINGS_TRANSLATIONS: Record<string, readonly string[]> = {
  "es": copyes,
  "pt-BR": copyptBR,
  "fr": copyfr,
  "de": copyde,
  "it": copyit,
  "pl": copypl,
  "hu": copyhu,
  "ru": copyru,
  "uk": copyuk,
  "tr": copytr,
  "id": copyid,
  "th": copyth,
  "ja": copyja,
  "ko": copyko,
  "zh-CN": copyzhCN,
  "zh-TW": copyzhTW,
  "ar": copyar,
  "fa": copyfa,
  "ur": copyur,
  "hi": copyhi,
  "bn": copybn,
};

/** `{ locale: { key: translation } }`, the shape `FORMS_DICT` merges. */
export const FORMS_FIELD_SETTINGS_I18N: Record<string, Record<string, string>> = indexAlignedTranslations({ keys: FIELD_SETTINGS_KEYS, translations: FIELD_SETTINGS_TRANSLATIONS });
