import * as copyzhCN from "../../../../locales/dock/zh-CN.js";
import * as copyzhTW from "../../../../locales/dock/zh-TW.js";
import * as copyptBR from "../../../../locales/dock/pt-BR.js";
/** Chat-pane adapter copy for zh-CN, zh-TW, pt-BR. Split from `../assistant-dock-i18n.ts` (size
 *  ratchet); that file is the public entry and documents the dictionary. */
export const CHAT_PANE_ZH_CN_ZH_TW_PT_BR: Record<string, Record<string, string>> = {
  "zh-CN": copyzhCN.chat,
  "zh-TW": copyzhTW.chat,
  "pt-BR": copyptBR.chat,
};
