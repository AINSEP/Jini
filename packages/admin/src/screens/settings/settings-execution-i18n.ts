import * as copyes from "../../screen-copy/settingsExecution/es.js";
import * as copyid from "../../screen-copy/settingsExecution/id.js";
import * as copyde from "../../screen-copy/settingsExecution/de.js";
import * as copyzhCN from "../../screen-copy/settingsExecution/zh-CN.js";
import * as copyzhTW from "../../screen-copy/settingsExecution/zh-TW.js";
import * as copyptBR from "../../screen-copy/settingsExecution/pt-BR.js";
import * as copyru from "../../screen-copy/settingsExecution/ru.js";
import * as copyfa from "../../screen-copy/settingsExecution/fa.js";
import * as copyar from "../../screen-copy/settingsExecution/ar.js";
import * as copyja from "../../screen-copy/settingsExecution/ja.js";
import * as copyko from "../../screen-copy/settingsExecution/ko.js";
import * as copypl from "../../screen-copy/settingsExecution/pl.js";
import * as copyhu from "../../screen-copy/settingsExecution/hu.js";
import * as copyfr from "../../screen-copy/settingsExecution/fr.js";
import * as copyuk from "../../screen-copy/settingsExecution/uk.js";
import * as copytr from "../../screen-copy/settingsExecution/tr.js";
import * as copyth from "../../screen-copy/settingsExecution/th.js";
import * as copyit from "../../screen-copy/settingsExecution/it.js";
import * as copyhi from "../../screen-copy/settingsExecution/hi.js";
import * as copyur from "../../screen-copy/settingsExecution/ur.js";
import * as copybn from "../../screen-copy/settingsExecution/bn.js";
import { ADMIN_COMMON_I18N } from "../../core/i18n-common.js";
/**
 * @file The Settings screen's own copy for its AI agent tab: what the admin's stored BYOK key
 * cannot do at the form's endpoint, plus the rest of the tab's own copy — `AdminByokKeyFooter`'s
 * "Saved to the server…" / "Stored on the server…" status lines, `AdminByokSettingsFooter`'s
 * "Settings saved." confirmation, and the Local CLI scope label.
 *
 * Not in `SettingsUi.tsx`'s `t`: that one reads `@jini-ai/ui`'s and `@jini-ai/cms`'s settings-dialog
 * dictionaries, which are other packages' copy. Not in `settings-capabilities-i18n.ts` either: that file is
 * the "no backend yet" notes.
 *
 * All six keys also live in the host's AI Assistant dictionary (`features/ai-assistant/ai-assistant-i18n.ts`) for AI Assistant's mount of
 * the same form. Every value here is copied from there verbatim, so the two screens word the ask
 * alike; the host's `__tests__/settings-execution-i18n.unit.test.ts` fails if either copy changes alone for the
 * two stored-key asks. No `en` block: English is this dict's own key text, so
 * `createDictionaryTranslator`'s `?? key` fallback already renders it for that locale — a literal
 * `en` entry mapping each key to itself would be dead weight.
 *
 * The Local CLI server-scope key names the host's product, so it carries a `{productName}` token in
 * the key and in every translation; the host fills it through `interpolate()` at each render site
 * (K3: product copy stays in the host). An unfilled token renders literally.
 */

import { createDictionaryTranslator } from '@jini-ai/core/text';
const SETTINGS_EXECUTION_DICT: Record<string, Record<string, string>> = {
  "es": copyes.SETTINGS_EXECUTION_DICT,
  "id": copyid.SETTINGS_EXECUTION_DICT,
  "de": copyde.SETTINGS_EXECUTION_DICT,
  "zh-CN": copyzhCN.SETTINGS_EXECUTION_DICT,
  "zh-TW": copyzhTW.SETTINGS_EXECUTION_DICT,
  "pt-BR": copyptBR.SETTINGS_EXECUTION_DICT,
  "ru": copyru.SETTINGS_EXECUTION_DICT,
  "fa": copyfa.SETTINGS_EXECUTION_DICT,
  "ar": copyar.SETTINGS_EXECUTION_DICT,
  "ja": copyja.SETTINGS_EXECUTION_DICT,
  "ko": copyko.SETTINGS_EXECUTION_DICT,
  "pl": copypl.SETTINGS_EXECUTION_DICT,
  "hu": copyhu.SETTINGS_EXECUTION_DICT,
  "fr": copyfr.SETTINGS_EXECUTION_DICT,
  "uk": copyuk.SETTINGS_EXECUTION_DICT,
  "tr": copytr.SETTINGS_EXECUTION_DICT,
  "th": copyth.SETTINGS_EXECUTION_DICT,
  "it": copyit.SETTINGS_EXECUTION_DICT,
  "hi": copyhi.SETTINGS_EXECUTION_DICT,
  "ur": copyur.SETTINGS_EXECUTION_DICT,
  "bn": copybn.SETTINGS_EXECUTION_DICT,
};

export const t = createDictionaryTranslator({ featureDictionary: SETTINGS_EXECUTION_DICT }, { commonDictionary: ADMIN_COMMON_I18N });

/** Keep the package's internal translation key stable while changing all rendered labels/ARIA.
 * Host dictionary overlays are the published extension point; installed packages stay untouched. */
export function aiAgentPanelDictionaries(
  { dictionaries, locales }: {
    dictionaries: Partial<Record<string, Readonly<Record<string, string>>>>;
    /** The host's admin locale list (each `code` gets the overlay). */
    locales: readonly { readonly code: string }[];
  }, _optional = {},
): Partial<Record<string, Record<string, string>>> {
  const result: Partial<Record<string, Record<string, string>>> = { ...dictionaries };
  // Through the translator, never an inline dictionary index (dictionary-lookup-sinks guard).
  for (const { code: locale } of locales) {
    const label = t({ locale: locale, key: 'AI agent' });
    result[locale] = { ...dictionaries[locale], 'Execution mode': label, 'AI agent': label };
  }
  return result;
}
