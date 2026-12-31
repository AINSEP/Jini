import * as copyuk from "../../screen-copy/externalMcp/uk.js";
import * as copytr from "../../screen-copy/externalMcp/tr.js";
import * as copyth from "../../screen-copy/externalMcp/th.js";
import * as copyit from "../../screen-copy/externalMcp/it.js";
import * as copyhi from "../../screen-copy/externalMcp/hi.js";
import * as copyur from "../../screen-copy/externalMcp/ur.js";
import * as copybn from "../../screen-copy/externalMcp/bn.js";
/** External-MCP copy, locales uk..bn — one third of `external-mcp-i18n.ts`'s dictionary, split only to keep
 *  each file under the 500-line limit; locale keys are disjoint across the parts. */
export const EXTERNAL_MCP_LOCALES_C: Record<string, Record<string, string>> = {
  "uk": copyuk.EXTERNAL_MCP_LOCALES_C,
  "tr": copytr.EXTERNAL_MCP_LOCALES_C,
  "th": copyth.EXTERNAL_MCP_LOCALES_C,
  "it": copyit.EXTERNAL_MCP_LOCALES_C,
  "hi": copyhi.EXTERNAL_MCP_LOCALES_C,
  "ur": copyur.EXTERNAL_MCP_LOCALES_C,
  "bn": copybn.EXTERNAL_MCP_LOCALES_C,
};
