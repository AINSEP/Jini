import * as copyuk from "../../screen-copy/observability/uk.js";
import * as copytr from "../../screen-copy/observability/tr.js";
import * as copyth from "../../screen-copy/observability/th.js";
import * as copyit from "../../screen-copy/observability/it.js";
import * as copyhi from "../../screen-copy/observability/hi.js";
import * as copyur from "../../screen-copy/observability/ur.js";
import * as copybn from "../../screen-copy/observability/bn.js";
/** @file Observability dictionary, locales uk, tr, th, it, hi, ur, bn — one slice of `OBSERVABILITY_DICT` (see `observability-i18n.ts`),
 *  split only to keep each file under the size limit. Values verbatim. */
export const OBSERVABILITY_LOCALES_C: Record<string, Record<string, string>> = {
  "uk": copyuk.OBSERVABILITY_LOCALES_C,
  "tr": copytr.OBSERVABILITY_LOCALES_C,
  "th": copyth.OBSERVABILITY_LOCALES_C,
  "it": copyit.OBSERVABILITY_LOCALES_C,
  "hi": copyhi.OBSERVABILITY_LOCALES_C,
  "ur": copyur.OBSERVABILITY_LOCALES_C,
  "bn": copybn.OBSERVABILITY_LOCALES_C,
};
