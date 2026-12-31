import * as copyes from "../../screen-copy/observability/es.js";
import * as copyid from "../../screen-copy/observability/id.js";
import * as copyde from "../../screen-copy/observability/de.js";
import * as copyzhCN from "../../screen-copy/observability/zh-CN.js";
import * as copyzhTW from "../../screen-copy/observability/zh-TW.js";
import * as copyptBR from "../../screen-copy/observability/pt-BR.js";
import * as copyru from "../../screen-copy/observability/ru.js";
import * as copyfa from "../../screen-copy/observability/fa.js";
import * as copyar from "../../screen-copy/observability/ar.js";
import * as copyja from "../../screen-copy/observability/ja.js";
import * as copyko from "../../screen-copy/observability/ko.js";
import * as copypl from "../../screen-copy/observability/pl.js";
import * as copyhu from "../../screen-copy/observability/hu.js";
import * as copyfr from "../../screen-copy/observability/fr.js";
import * as copyuk from "../../screen-copy/observability/uk.js";
import * as copytr from "../../screen-copy/observability/tr.js";
import * as copyth from "../../screen-copy/observability/th.js";
import * as copyit from "../../screen-copy/observability/it.js";
import * as copyhi from "../../screen-copy/observability/hi.js";
import * as copyur from "../../screen-copy/observability/ur.js";
import * as copybn from "../../screen-copy/observability/bn.js";
/** @file Database tab subtitle for a host without timing reads, when only its queries show. */
import { KEY } from "../../screen-copy/observability/query-keys.js";

const ROWS: Record<string, string> = {
  "es": copyes.query,
  "id": copyid.query,
  "de": copyde.query,
  "zh-CN": copyzhCN.query,
  "zh-TW": copyzhTW.query,
  "pt-BR": copyptBR.query,
  "ru": copyru.query,
  "fa": copyfa.query,
  "ar": copyar.query,
  "ja": copyja.query,
  "ko": copyko.query,
  "pl": copypl.query,
  "hu": copyhu.query,
  "fr": copyfr.query,
  "uk": copyuk.query,
  "tr": copytr.query,
  "th": copyth.query,
  "it": copyit.query,
  "hi": copyhi.query,
  "ur": copyur.query,
  "bn": copybn.query,
};

export const OBSERVABILITY_LOCALES_QUERIES: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(ROWS).map(([locale, copy]) => [locale, { [KEY]: copy }]),
);
