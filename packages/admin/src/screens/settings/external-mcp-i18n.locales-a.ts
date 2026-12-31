import * as copyes from "../../screen-copy/externalMcp/es.js";
import * as copyid from "../../screen-copy/externalMcp/id.js";
import * as copyde from "../../screen-copy/externalMcp/de.js";
import * as copyzhCN from "../../screen-copy/externalMcp/zh-CN.js";
import * as copyzhTW from "../../screen-copy/externalMcp/zh-TW.js";
import * as copyptBR from "../../screen-copy/externalMcp/pt-BR.js";
import * as copyru from "../../screen-copy/externalMcp/ru.js";
/** External-MCP copy, locales es..ru — one third of `external-mcp-i18n.ts`'s dictionary, split only to keep
 *  each file under the 500-line limit; locale keys are disjoint across the parts. */
export const EXTERNAL_MCP_LOCALES_A: Record<string, Record<string, string>> = {
  "es": copyes.EXTERNAL_MCP_LOCALES_A,
  "id": copyid.EXTERNAL_MCP_LOCALES_A,
  "de": copyde.EXTERNAL_MCP_LOCALES_A,
  "zh-CN": copyzhCN.EXTERNAL_MCP_LOCALES_A,
  "zh-TW": copyzhTW.EXTERNAL_MCP_LOCALES_A,
  "pt-BR": copyptBR.EXTERNAL_MCP_LOCALES_A,
  "ru": copyru.EXTERNAL_MCP_LOCALES_A,
};
