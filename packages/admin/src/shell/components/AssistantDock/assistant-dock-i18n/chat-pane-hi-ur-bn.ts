import * as copyhi from "../../../../locales/dock/hi.js";
import * as copyur from "../../../../locales/dock/ur.js";
import * as copybn from "../../../../locales/dock/bn.js";
/** Chat-pane adapter copy for hi, ur, bn. Split from `../assistant-dock-i18n.ts` (size
 *  ratchet); that file is the public entry and documents the dictionary. */
export const CHAT_PANE_HI_UR_BN: Record<string, Record<string, string>> = {
  "hi": copyhi.chat,
  "ur": copyur.chat,
  "bn": copybn.chat,
};
