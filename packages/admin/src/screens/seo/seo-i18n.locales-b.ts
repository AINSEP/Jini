import * as copyptBR from "../../screen-copy/seo/pt-BR.js";
import * as copyru from "../../screen-copy/seo/ru.js";
import * as copyfa from "../../screen-copy/seo/fa.js";
import * as copyar from "../../screen-copy/seo/ar.js";
import * as copyja from "../../screen-copy/seo/ja.js";
import * as copyko from "../../screen-copy/seo/ko.js";

/** SEO screen translations for pt-BR, ru, fa, ar, ja, ko. Split from `seo-i18n.ts` (file-size limit); merged there in order. */
export const SEO_LOCALES_B: Record<string, Record<string, string>> = {
  "pt-BR": copyptBR.SEO_LOCALES_B,
  "ru": copyru.SEO_LOCALES_B,
  "fa": copyfa.SEO_LOCALES_B,
  "ar": copyar.SEO_LOCALES_B,
  "ja": copyja.SEO_LOCALES_B,
  "ko": copyko.SEO_LOCALES_B,
};
