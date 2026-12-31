import { dialog as dialogen } from "../locales/security/en.js";
import { dialog as dialoges } from "../locales/security/es.js";
import { dialog as dialogde } from "../locales/security/de.js";
import { dialog as dialogfr } from "../locales/security/fr.js";
import { dialog as dialogit } from "../locales/security/it.js";
import { dialog as dialogptBR } from "../locales/security/pt-BR.js";
import { dialog as dialogpl } from "../locales/security/pl.js";
import { dialog as dialoghu } from "../locales/security/hu.js";
import { dialog as dialogtr } from "../locales/security/tr.js";
import { dialog as dialogru } from "../locales/security/ru.js";
import { dialog as dialoguk } from "../locales/security/uk.js";
import { dialog as dialogid } from "../locales/security/id.js";
import { dialog as dialogar } from "../locales/security/ar.js";
import { dialog as dialogfa } from "../locales/security/fa.js";
import { dialog as dialoghi } from "../locales/security/hi.js";
import { dialog as dialogbn } from "../locales/security/bn.js";
import { dialog as dialogur } from "../locales/security/ur.js";
import { dialog as dialogja } from "../locales/security/ja.js";
import { dialog as dialogko } from "../locales/security/ko.js";
import { dialog as dialogth } from "../locales/security/th.js";
import { dialog as dialogzhCN } from "../locales/security/zh-CN.js";
import { dialog as dialogzhTW } from "../locales/security/zh-TW.js";
import type { LocaleDictionary } from '@jini-ai/core/text';
import { bindSecurityDictionary, type SecurityDictionary } from '../locales/security-binding.js';
export type { SecurityDictionary } from '../locales/security-binding.js';
export { sharedKeyReplaceWarning, copyKeysResultText, accessTokensLoadErrorMessage, accessTokenSaveErrorMessage, accessTokenRemoveErrorMessage, accessTokenMakeDefaultErrorMessage, accessTokenDuplicateNameMessage, removeDialogLastRowNote, siteKeyLoadErrorMessage, siteKeyGenerateErrorMessage, siteKeyRevealErrorMessage } from './security-copy.js';
import { SECURITY_DICT_PART_1 } from "./i18n/security-dict-1.js";
import { SECURITY_DICT_PART_2 } from "./i18n/security-dict-2.js";
import { SECURITY_DICT_PART_3 } from "./i18n/security-dict-3.js";
import { SECURITY_DICT_PART_4 } from "./i18n/security-dict-4.js";
import { SECURITY_DICT_PART_5 } from "./i18n/security-dict-5.js";
import { SECURITY_DICT_PART_6 } from "./i18n/security-dict-6.js";

/** Feature-specific Security copy. Shared chrome such as Save and Cancel falls back to COMMON_I18N. */
const SECURITY_DICT: Record<string, Record<string, string>> = { ...SECURITY_DICT_PART_1, ...SECURITY_DICT_PART_2, ...SECURITY_DICT_PART_3, ...SECURITY_DICT_PART_4, ...SECURITY_DICT_PART_5, ...SECURITY_DICT_PART_6 };


const dialogs = {
  "en": dialogen,
  "es": dialoges,
  "de": dialogde,
  "fr": dialogfr,
  "it": dialogit,
  "pt-BR": dialogptBR,
  "pl": dialogpl,
  "hu": dialoghu,
  "tr": dialogtr,
  "ru": dialogru,
  "uk": dialoguk,
  "id": dialogid,
  "ar": dialogar,
  "fa": dialogfa,
  "hi": dialoghi,
  "bn": dialogbn,
  "ur": dialogur,
  "ja": dialogja,
  "ko": dialogko,
  "th": dialogth,
  "zh-CN": dialogzhCN,
  "zh-TW": dialogzhTW,
};

export function createSecurityDictionary(
  input: { commonDictionary: LocaleDictionary; productName: string },
  _optional = {},
): SecurityDictionary {
  return bindSecurityDictionary({ dictionary: SECURITY_DICT, dialogs }, input);
}
