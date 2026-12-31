import * as copyja from "../../../../locales/dock/ja.js";
import * as copyko from "../../../../locales/dock/ko.js";
import * as copypl from "../../../../locales/dock/pl.js";
/** Chat-pane adapter copy for ja, ko, pl. Split from `../assistant-dock-i18n.ts` (size
 *  ratchet); that file is the public entry and documents the dictionary. */
export const CHAT_PANE_JA_KO_PL: Record<string, Record<string, string>> = {
  "ja": copyja.chat,
  "ko": copyko.chat,
  "pl": copypl.chat,
};
