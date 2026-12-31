import * as copyes from "../../screen-copy/seo/es.js";
import * as copyid from "../../screen-copy/seo/id.js";
import * as copyde from "../../screen-copy/seo/de.js";
import * as copyzhCN from "../../screen-copy/seo/zh-CN.js";
import * as copyzhTW from "../../screen-copy/seo/zh-TW.js";

/** SEO screen translations for es, id, de, zh-CN, zh-TW. Split from `seo-i18n.ts` (file-size limit); merged there in order. */
export const SEO_LOCALES_A: Record<string, Record<string, string>> = {
  "es": copyes.SEO_LOCALES_A,
  "id": copyid.SEO_LOCALES_A,
  "de": copyde.SEO_LOCALES_A,
  "zh-CN": copyzhCN.SEO_LOCALES_A,
  "zh-TW": copyzhTW.SEO_LOCALES_A,
};
