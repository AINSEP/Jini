import * as copyes from "../../screen-copy/settingsMemory/es.js";
import * as copyid from "../../screen-copy/settingsMemory/id.js";
import * as copyde from "../../screen-copy/settingsMemory/de.js";
import * as copyzhCN from "../../screen-copy/settingsMemory/zh-CN.js";
import * as copyzhTW from "../../screen-copy/settingsMemory/zh-TW.js";
import * as copyptBR from "../../screen-copy/settingsMemory/pt-BR.js";
import * as copyru from "../../screen-copy/settingsMemory/ru.js";
import * as copyfa from "../../screen-copy/settingsMemory/fa.js";
import * as copyar from "../../screen-copy/settingsMemory/ar.js";
import * as copyja from "../../screen-copy/settingsMemory/ja.js";
import * as copyko from "../../screen-copy/settingsMemory/ko.js";
import * as copypl from "../../screen-copy/settingsMemory/pl.js";
/** Settings -> Memory panel copy, locales es..pl — one half of `settings-memory-i18n.ts`'s dictionary, split
 *  only to keep each file under the 500-line limit; locale keys are disjoint across the halves. */
export const SETTINGS_MEMORY_LOCALES_A: Record<string, Record<string, string>> = {
  "es": copyes.SETTINGS_MEMORY_LOCALES_A,
  "id": copyid.SETTINGS_MEMORY_LOCALES_A,
  "de": copyde.SETTINGS_MEMORY_LOCALES_A,
  "zh-CN": copyzhCN.SETTINGS_MEMORY_LOCALES_A,
  "zh-TW": copyzhTW.SETTINGS_MEMORY_LOCALES_A,
  "pt-BR": copyptBR.SETTINGS_MEMORY_LOCALES_A,
  "ru": copyru.SETTINGS_MEMORY_LOCALES_A,
  "fa": copyfa.SETTINGS_MEMORY_LOCALES_A,
  "ar": copyar.SETTINGS_MEMORY_LOCALES_A,
  "ja": copyja.SETTINGS_MEMORY_LOCALES_A,
  "ko": copyko.SETTINGS_MEMORY_LOCALES_A,
  "pl": copypl.SETTINGS_MEMORY_LOCALES_A,
};
