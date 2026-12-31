/** Shipped settings dictionaries keyed by locale. Hosts pass the aggregate directly to
 * I18nProvider; individual catalog bindings stay local to this assembly.
 */
import type { Locale, TranslationDict } from '../types.js';
import { SETTINGS_DIALOG_EN } from './settings-dialog.en.js';
import { SETTINGS_DIALOG_ES as spanish } from './settings-dialog.es.js';
import { SETTINGS_DIALOG_ID } from './settings-dialog.id.js';
import { SETTINGS_DIALOG_DE } from './settings-dialog.de.js';
import { SETTINGS_DIALOG_ZH_CN } from './settings-dialog.zh-CN.js';
import { SETTINGS_DIALOG_ZH_TW } from './settings-dialog.zh-TW.js';
import { SETTINGS_DIALOG_PT_BR } from './settings-dialog.pt-BR.js';
import { SETTINGS_DIALOG_RU } from './settings-dialog.ru.js';
import { SETTINGS_DIALOG_FA } from './settings-dialog.fa.js';
import { SETTINGS_DIALOG_AR } from './settings-dialog.ar.js';
import { SETTINGS_DIALOG_JA } from './settings-dialog.ja.js';
import { SETTINGS_DIALOG_KO } from './settings-dialog.ko.js';
import { SETTINGS_DIALOG_PL } from './settings-dialog.pl.js';
import { SETTINGS_DIALOG_HU } from './settings-dialog.hu.js';
import { SETTINGS_DIALOG_FR } from './settings-dialog.fr.js';
import { SETTINGS_DIALOG_UK } from './settings-dialog.uk.js';
import { SETTINGS_DIALOG_TR } from './settings-dialog.tr.js';
import { SETTINGS_DIALOG_TH } from './settings-dialog.th.js';
import { SETTINGS_DIALOG_IT } from './settings-dialog.it.js';
import { SETTINGS_DIALOG_HI } from './settings-dialog.hi.js';
import { SETTINGS_DIALOG_UR } from './settings-dialog.ur.js';
import { SETTINGS_DIALOG_BN } from './settings-dialog.bn.js';

// A local binding keeps the compatibility export from linking the Spanish chunk into the loader entry.
export const SETTINGS_DIALOG_ES = spanish;

/** Every locale this package ships a settings-dialog translation for. */
export const SETTINGS_DIALOG_DICTIONARIES: Partial<Record<Locale, TranslationDict>> = {
  en: SETTINGS_DIALOG_EN,
  es: SETTINGS_DIALOG_ES,
  id: SETTINGS_DIALOG_ID,
  de: SETTINGS_DIALOG_DE,
  'zh-CN': SETTINGS_DIALOG_ZH_CN,
  'zh-TW': SETTINGS_DIALOG_ZH_TW,
  'pt-BR': SETTINGS_DIALOG_PT_BR,
  ru: SETTINGS_DIALOG_RU,
  fa: SETTINGS_DIALOG_FA,
  ar: SETTINGS_DIALOG_AR,
  ja: SETTINGS_DIALOG_JA,
  ko: SETTINGS_DIALOG_KO,
  pl: SETTINGS_DIALOG_PL,
  hu: SETTINGS_DIALOG_HU,
  fr: SETTINGS_DIALOG_FR,
  uk: SETTINGS_DIALOG_UK,
  tr: SETTINGS_DIALOG_TR,
  th: SETTINGS_DIALOG_TH,
  it: SETTINGS_DIALOG_IT,
  hi: SETTINGS_DIALOG_HI,
  ur: SETTINGS_DIALOG_UR,
  bn: SETTINGS_DIALOG_BN,
};

export { SETTINGS_DIALOG_EN };
export type { TranslationDict as SettingsDialogDict } from '../types.js';
