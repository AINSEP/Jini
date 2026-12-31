import * as copyfa from "../../locales/security/fa.js";
import * as copyhi from "../../locales/security/hi.js";
import * as copybn from "../../locales/security/bn.js";
/**
 * @file Locale data for the security dictionary, part 4 of 6. Plain per-locale tables only; the factory in
 * `../security-i18n.ts` merges the parts and binds the host's names and common fallback.
 */

export const SECURITY_DICT_PART_4: Record<string, Record<string, string>> = {
  "fa": copyfa.security,
  "hi": copyhi.security,
  "bn": copybn.security,
};
