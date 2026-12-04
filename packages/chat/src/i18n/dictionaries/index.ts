import { EN } from './en.js';
import { ES } from './es.js';
import { ID } from './id.js';
import { DE } from './de.js';
import { ZH_CN } from './zh-CN.js';
import { ZH_TW } from './zh-TW.js';
import { PT_BR } from './pt-BR.js';
import { RU } from './ru.js';
import { FA } from './fa.js';
import { AR } from './ar.js';
import { JA } from './ja.js';
import { KO } from './ko.js';
import { PL } from './pl.js';
import { HU } from './hu.js';
import { FR } from './fr.js';
import { UK } from './uk.js';
import { TR } from './tr.js';
import { TH } from './th.js';
import { IT } from './it.js';
import { HI } from './hi.js';
import { UR } from './ur.js';
import { BN } from './bn.js';

import type { ChatDictionary } from './en.js';

type ChatLocale =
  | 'en' | 'es' | 'id' | 'de' | 'zh-CN' | 'zh-TW' | 'pt-BR' | 'ru' | 'fa' | 'ar' | 'ja'
  | 'ko' | 'pl' | 'hu' | 'fr' | 'uk' | 'tr' | 'th' | 'it' | 'hi' | 'ur' | 'bn';

/** Bundled chat copy indexed by supported language tag. */
export const CHAT_DICTIONARIES: Readonly<Record<ChatLocale, ChatDictionary>> = {
  "en": EN,
  "es": ES,
  "id": ID,
  "de": DE,
  "zh-CN": ZH_CN,
  "zh-TW": ZH_TW,
  "pt-BR": PT_BR,
  "ru": RU,
  "fa": FA,
  "ar": AR,
  "ja": JA,
  "ko": KO,
  "pl": PL,
  "hu": HU,
  "fr": FR,
  "uk": UK,
  "tr": TR,
  "th": TH,
  "it": IT,
  "hi": HI,
  "ur": UR,
  "bn": BN,
};
