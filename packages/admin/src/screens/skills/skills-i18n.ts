import * as copyes from "../../locales/skills/es.js";
import * as copyfr from "../../locales/skills/fr.js";
import * as copyde from "../../locales/skills/de.js";
import * as copyit from "../../locales/skills/it.js";
import * as copyptBR from "../../locales/skills/pt-BR.js";
import * as copyid from "../../locales/skills/id.js";
import * as copypl from "../../locales/skills/pl.js";
import * as copytr from "../../locales/skills/tr.js";
import * as copyhu from "../../locales/skills/hu.js";
import * as copyru from "../../locales/skills/ru.js";
import * as copyuk from "../../locales/skills/uk.js";
import * as copyar from "../../locales/skills/ar.js";
import * as copyfa from "../../locales/skills/fa.js";
import * as copyur from "../../locales/skills/ur.js";
import * as copyhi from "../../locales/skills/hi.js";
import * as copybn from "../../locales/skills/bn.js";
import * as copyth from "../../locales/skills/th.js";
import * as copyja from "../../locales/skills/ja.js";
import * as copyko from "../../locales/skills/ko.js";
import * as copyzhCN from "../../locales/skills/zh-CN.js";
import * as copyzhTW from "../../locales/skills/zh-TW.js";


import { ADMIN_COMMON_I18N as COMMON_I18N } from "../../core/i18n-common.js";
import { SKILLS_PAGE_DICT } from "./skills-page-dictionary.js";

import { createDictionaryTranslator, mergeLocaleOverlays } from '@jini-ai/core/text';
/**
 * @file Translations for the Skills page and skill-install confirmation, which
 * renders both on the Skills page and inside the translated chat dock. Before this existed its
 * "Dismiss" button and "Install skill" dialog name were English for every locale (bug 11-02 o2).
 * "Cancel" comes from `COMMON_I18N`. Same lookup shape as `database-i18n.tsx`: feature keys first,
 * shared chrome second, English key on a miss.
 */
const SKILLS_DICT: Record<string, Record<string, string>> = {
  "es": copyes.SKILLS_DICT,
  "fr": copyfr.SKILLS_DICT,
  "de": copyde.SKILLS_DICT,
  "it": copyit.SKILLS_DICT,
  "pt-BR": copyptBR.SKILLS_DICT,
  "id": copyid.SKILLS_DICT,
  "pl": copypl.SKILLS_DICT,
  "tr": copytr.SKILLS_DICT,
  "hu": copyhu.SKILLS_DICT,
  "ru": copyru.SKILLS_DICT,
  "uk": copyuk.SKILLS_DICT,
  "ar": copyar.SKILLS_DICT,
  "fa": copyfa.SKILLS_DICT,
  "ur": copyur.SKILLS_DICT,
  "hi": copyhi.SKILLS_DICT,
  "bn": copybn.SKILLS_DICT,
  "th": copyth.SKILLS_DICT,
  "ja": copyja.SKILLS_DICT,
  "ko": copyko.SKILLS_DICT,
  "zh-CN": copyzhCN.SKILLS_DICT,
  "zh-TW": copyzhTW.SKILLS_DICT,
};

const dictionary = mergeLocaleOverlays({ base: SKILLS_PAGE_DICT }, { overlays: [SKILLS_DICT] });
export const t = createDictionaryTranslator({ featureDictionary: dictionary }, { commonDictionary: COMMON_I18N });
