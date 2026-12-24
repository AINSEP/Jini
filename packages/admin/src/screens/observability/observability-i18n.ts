import { ADMIN_COMMON_I18N } from "../../core/i18n-common.js";

import { createDictionaryTranslator } from '@jini-ai/core/text';
import { OBSERVABILITY_LOCALES_A } from "./observability-i18n.locales-a.js";
import { OBSERVABILITY_LOCALES_B } from "./observability-i18n.locales-b.js";
import { OBSERVABILITY_LOCALES_C } from "./observability-i18n.locales-c.js";
import { OBSERVABILITY_LOCALES_TOOL_GAPS } from "./observability-i18n.tool-gaps.js";
import { OBSERVABILITY_LOCALES_SPEED } from "./observability-i18n.speed.js";
import { OBSERVABILITY_LOCALES_TRACE } from "./observability-i18n.trace.js";
import { OBSERVABILITY_LOCALES_QUERIES } from "./observability-i18n.queries.js";
/**
 * @file Translations for the Observability page (`/admin/observability`). Same shape as
 * `security/security-i18n.ts`: a flat `DICT[locale][englishKey] = translation` map, `t =
 * createDictionaryTranslator(DICT)`.
 *
 */

function mergeByLocale(base: Record<string, Record<string, string>>, extra: Record<string, Record<string, string>>): Record<string, Record<string, string>> {
  return Object.fromEntries(Object.entries(base).map(([locale, copy]) => [locale, { ...copy, ...extra[locale] }]));
}

const OBSERVABILITY_DICT: Record<string, Record<string, string>> = {
  ...mergeByLocale(mergeByLocale(mergeByLocale(mergeByLocale({ ...OBSERVABILITY_LOCALES_A, ...OBSERVABILITY_LOCALES_B, ...OBSERVABILITY_LOCALES_C }, OBSERVABILITY_LOCALES_TOOL_GAPS), OBSERVABILITY_LOCALES_SPEED), OBSERVABILITY_LOCALES_TRACE), OBSERVABILITY_LOCALES_QUERIES),
};

export const t = createDictionaryTranslator({ featureDictionary: OBSERVABILITY_DICT }, { commonDictionary: ADMIN_COMMON_I18N });
