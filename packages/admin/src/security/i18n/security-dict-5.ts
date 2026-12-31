import * as copyur from "../../locales/security/ur.js";
import * as copyja from "../../locales/security/ja.js";
import * as copyko from "../../locales/security/ko.js";
/**
 * @file Locale data for the security dictionary, part 5 of 6. Plain per-locale tables only; the factory in
 * `../security-i18n.ts` merges the parts and binds the host's names and common fallback.
 */

export const SECURITY_DICT_PART_5: Record<string, Record<string, string>> = {
  "ur": copyur.security,
  "ja": copyja.security,
  "ko": copyko.security,
};
