import * as copyhu from "../../screen-copy/settingsMemory/hu.js";
import * as copyfr from "../../screen-copy/settingsMemory/fr.js";
import * as copyuk from "../../screen-copy/settingsMemory/uk.js";
import * as copytr from "../../screen-copy/settingsMemory/tr.js";
import * as copyth from "../../screen-copy/settingsMemory/th.js";
import * as copyit from "../../screen-copy/settingsMemory/it.js";
import * as copyhi from "../../screen-copy/settingsMemory/hi.js";
import * as copyur from "../../screen-copy/settingsMemory/ur.js";
import * as copybn from "../../screen-copy/settingsMemory/bn.js";
/** Settings -> Memory panel copy, locales hu..bn — one half of `settings-memory-i18n.ts`'s dictionary, split
 *  only to keep each file under the 500-line limit; locale keys are disjoint across the halves. */
export const SETTINGS_MEMORY_LOCALES_B: Record<string, Record<string, string>> = {
  "hu": copyhu.SETTINGS_MEMORY_LOCALES_B,
  "fr": copyfr.SETTINGS_MEMORY_LOCALES_B,
  "uk": copyuk.SETTINGS_MEMORY_LOCALES_B,
  "tr": copytr.SETTINGS_MEMORY_LOCALES_B,
  "th": copyth.SETTINGS_MEMORY_LOCALES_B,
  "it": copyit.SETTINGS_MEMORY_LOCALES_B,
  "hi": copyhi.SETTINGS_MEMORY_LOCALES_B,
  "ur": copyur.SETTINGS_MEMORY_LOCALES_B,
  "bn": copybn.SETTINGS_MEMORY_LOCALES_B,
};
