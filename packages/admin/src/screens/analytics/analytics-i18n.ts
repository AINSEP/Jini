import * as copyes from "../../screen-copy/analytics/es.js";
import * as copyid from "../../screen-copy/analytics/id.js";
import * as copyde from "../../screen-copy/analytics/de.js";
import * as copyzhCN from "../../screen-copy/analytics/zh-CN.js";
import * as copyzhTW from "../../screen-copy/analytics/zh-TW.js";
import * as copyptBR from "../../screen-copy/analytics/pt-BR.js";
import * as copyru from "../../screen-copy/analytics/ru.js";
import * as copyfa from "../../screen-copy/analytics/fa.js";
import * as copyar from "../../screen-copy/analytics/ar.js";
import * as copyja from "../../screen-copy/analytics/ja.js";
import * as copyko from "../../screen-copy/analytics/ko.js";
import * as copypl from "../../screen-copy/analytics/pl.js";
import * as copyhu from "../../screen-copy/analytics/hu.js";
import * as copyfr from "../../screen-copy/analytics/fr.js";
import * as copyuk from "../../screen-copy/analytics/uk.js";
import * as copytr from "../../screen-copy/analytics/tr.js";
import * as copyth from "../../screen-copy/analytics/th.js";
import * as copyit from "../../screen-copy/analytics/it.js";
import * as copyhi from "../../screen-copy/analytics/hi.js";
import * as copyur from "../../screen-copy/analytics/ur.js";
import * as copybn from "../../screen-copy/analytics/bn.js";
import { ADMIN_COMMON_I18N } from "../../core/i18n-common.js";
import { createDictionaryTranslator } from '@jini-ai/core/text';
/**
 * @file Translations for the Analytics screen (`/admin/analytics`) — the raw recent-hits table and
 * its "not a dashboard yet" honesty notice. **21 locales**, not one: es, id, de, zh-CN, zh-TW,
 * pt-BR, ru, fa, ar, ja, ko, pl, hu, fr, uk, tr, th, it, hi, ur, bn. (This header said "Spanish
 * translation" until 2026-08-24 — accurate when written at `300406e7`, when the file held exactly
 * one locale, and falsified by `8d800679` which added 17 more without touching it.)
 *
 * Each key IS the English sentence rendered by `Analytics.tsx`. `Jini packages/ui/src/features/i18n/dictionary-translator.ts`
 * resolves a miss as `?? key`, so a key edited in one place and not here renders English in every
 * other locale — silently, with no error and no failing test. Editing a string here or there is a
 * 21-block change, always.
 */

const ANALYTICS_DICT: Record<string, Record<string, string>> = {
  "es": copyes.ANALYTICS_DICT,
  "id": copyid.ANALYTICS_DICT,
  "de": copyde.ANALYTICS_DICT,
  "zh-CN": copyzhCN.ANALYTICS_DICT,
  "zh-TW": copyzhTW.ANALYTICS_DICT,
  "pt-BR": copyptBR.ANALYTICS_DICT,
  "ru": copyru.ANALYTICS_DICT,
  "fa": copyfa.ANALYTICS_DICT,
  "ar": copyar.ANALYTICS_DICT,
  "ja": copyja.ANALYTICS_DICT,
  "ko": copyko.ANALYTICS_DICT,
  "pl": copypl.ANALYTICS_DICT,
  "hu": copyhu.ANALYTICS_DICT,
  "fr": copyfr.ANALYTICS_DICT,
  "uk": copyuk.ANALYTICS_DICT,
  "tr": copytr.ANALYTICS_DICT,
  "th": copyth.ANALYTICS_DICT,
  "it": copyit.ANALYTICS_DICT,
  "hi": copyhi.ANALYTICS_DICT,
  "ur": copyur.ANALYTICS_DICT,
  "bn": copybn.ANALYTICS_DICT,
};

export const t = createDictionaryTranslator({ featureDictionary: ANALYTICS_DICT }, { commonDictionary: ADMIN_COMMON_I18N });
