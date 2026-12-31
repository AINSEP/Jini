import * as copyth from "../../locales/security/th.js";
import * as copyzhCN from "../../locales/security/zh-CN.js";
import * as copyzhTW from "../../locales/security/zh-TW.js";
/**
 * @file Locale data for the security dictionary, part 6 of 6. Plain per-locale tables only; the factory in
 * `../security-i18n.ts` merges the parts and binds the host's names and common fallback.
 */

export const SECURITY_DICT_PART_6: Record<string, Record<string, string>> = {
  "th": copyth.security,
  "zh-CN": copyzhCN.security,
  "zh-TW": copyzhTW.security,
};
