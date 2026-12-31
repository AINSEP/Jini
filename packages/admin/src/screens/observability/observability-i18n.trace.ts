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
import type { TranslationRow } from "../../core/i18n-types.js";

/** @file Copy for the timing tabs, launches and Clear dialog; each row is in the key order below. */
import { KEYS } from "../../screen-copy/observability/trace-keys.js";

const ROWS: Record<string, TranslationRow<typeof KEYS>> = {
  "es": copyes.trace,
  "id": copyid.trace,
  "de": copyde.trace,
  "zh-CN": copyzhCN.trace,
  "zh-TW": copyzhTW.trace,
  "pt-BR": copyptBR.trace,
  "ru": copyru.trace,
  "fa": copyfa.trace,
  "ar": copyar.trace,
  "ja": copyja.trace,
  "ko": copyko.trace,
  "pl": copypl.trace,
  "hu": copyhu.trace,
  "fr": copyfr.trace,
  "uk": copyuk.trace,
  "tr": copytr.trace,
  "th": copyth.trace,
  "it": copyit.trace,
  "hi": copyhi.trace,
  "ur": copyur.trace,
  "bn": copybn.trace,
};

export const OBSERVABILITY_LOCALES_TRACE: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(ROWS).map(([locale, row]) => [locale, Object.fromEntries(KEYS.map((key, index) => [key, row[index] as string]))]),
);
