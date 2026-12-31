import * as copypl from "../../screen-copy/seo/pl.js";
import * as copyhu from "../../screen-copy/seo/hu.js";
import * as copyfr from "../../screen-copy/seo/fr.js";
import * as copyuk from "../../screen-copy/seo/uk.js";
import * as copytr from "../../screen-copy/seo/tr.js";
import * as copyth from "../../screen-copy/seo/th.js";

/** SEO screen translations for pl, hu, fr, uk, tr, th. Split from `seo-i18n.ts` (file-size limit); merged there in order. */
export const SEO_LOCALES_C: Record<string, Record<string, string>> = {
  "pl": copypl.SEO_LOCALES_C,
  "hu": copyhu.SEO_LOCALES_C,
  "fr": copyfr.SEO_LOCALES_C,
  "uk": copyuk.SEO_LOCALES_C,
  "tr": copytr.SEO_LOCALES_C,
  "th": copyth.SEO_LOCALES_C,
};
