import * as copypl from "../../locales/security/pl.js";
import * as copyhu from "../../locales/security/hu.js";
import * as copytr from "../../locales/security/tr.js";
import * as copyru from "../../locales/security/ru.js";
/**
 * @file Locale data for the security dictionary, part 2 of 6. Plain per-locale tables only; the factory in
 * `../security-i18n.ts` merges the parts and binds the host's names and common fallback.
 */

export const SECURITY_DICT_PART_2: Record<string, Record<string, string>> = {
  "pl": copypl.security,
  "hu": copyhu.security,
  "tr": copytr.security,
  "ru": copyru.security,
};
