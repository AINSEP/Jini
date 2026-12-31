import * as copyes from "../../screen-copy/observability/es.js";
import * as copyid from "../../screen-copy/observability/id.js";
import * as copyde from "../../screen-copy/observability/de.js";
import * as copyzhCN from "../../screen-copy/observability/zh-CN.js";
import * as copyzhTW from "../../screen-copy/observability/zh-TW.js";
import * as copyptBR from "../../screen-copy/observability/pt-BR.js";
import * as copyru from "../../screen-copy/observability/ru.js";
/** @file Observability dictionary, locales es, id, de, zh-CN, zh-TW, pt-BR, ru — one slice of `OBSERVABILITY_DICT` (see `observability-i18n.ts`),
 *  split only to keep each file under the size limit. Values verbatim. */
export const OBSERVABILITY_LOCALES_A: Record<string, Record<string, string>> = {
  "es": copyes.OBSERVABILITY_LOCALES_A,
  "id": copyid.OBSERVABILITY_LOCALES_A,
  "de": copyde.OBSERVABILITY_LOCALES_A,
  "zh-CN": copyzhCN.OBSERVABILITY_LOCALES_A,
  "zh-TW": copyzhTW.OBSERVABILITY_LOCALES_A,
  "pt-BR": copyptBR.OBSERVABILITY_LOCALES_A,
  "ru": copyru.OBSERVABILITY_LOCALES_A,
};
