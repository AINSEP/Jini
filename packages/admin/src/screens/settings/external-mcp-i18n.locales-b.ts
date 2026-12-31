import * as copyfa from "../../screen-copy/externalMcp/fa.js";
import * as copyar from "../../screen-copy/externalMcp/ar.js";
import * as copyja from "../../screen-copy/externalMcp/ja.js";
import * as copyko from "../../screen-copy/externalMcp/ko.js";
import * as copypl from "../../screen-copy/externalMcp/pl.js";
import * as copyhu from "../../screen-copy/externalMcp/hu.js";
import * as copyfr from "../../screen-copy/externalMcp/fr.js";
/** External-MCP copy, locales fa..fr — one third of `external-mcp-i18n.ts`'s dictionary, split only to keep
 *  each file under the 500-line limit; locale keys are disjoint across the parts. */
export const EXTERNAL_MCP_LOCALES_B: Record<string, Record<string, string>> = {
  "fa": copyfa.EXTERNAL_MCP_LOCALES_B,
  "ar": copyar.EXTERNAL_MCP_LOCALES_B,
  "ja": copyja.EXTERNAL_MCP_LOCALES_B,
  "ko": copyko.EXTERNAL_MCP_LOCALES_B,
  "pl": copypl.EXTERNAL_MCP_LOCALES_B,
  "hu": copyhu.EXTERNAL_MCP_LOCALES_B,
  "fr": copyfr.EXTERNAL_MCP_LOCALES_B,
};
