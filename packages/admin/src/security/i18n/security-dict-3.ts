import * as copyuk from "../../locales/security/uk.js";
import * as copyid from "../../locales/security/id.js";
import * as copyar from "../../locales/security/ar.js";
/**
 * @file Locale data for the security dictionary, part 3 of 6. Plain per-locale tables only; the factory in
 * `../security-i18n.ts` merges the parts and binds the host's names and common fallback.
 */

export const SECURITY_DICT_PART_3: Record<string, Record<string, string>> = {
  "uk": copyuk.security,
  "id": copyid.security,
  "ar": copyar.security,
};
