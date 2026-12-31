import * as copyen from "../../locales/security/en.js";
import * as copyes from "../../locales/security/es.js";
import * as copyde from "../../locales/security/de.js";
import * as copyfr from "../../locales/security/fr.js";
import * as copyit from "../../locales/security/it.js";
import * as copyptBR from "../../locales/security/pt-BR.js";
/**
 * @file Locale data for the security dictionary, part 1 of 6. Plain per-locale tables only; the factory in
 * `../security-i18n.ts` merges the parts and binds the host's names and common fallback.
 */

/** Feature-specific Security copy. Shared chrome such as Save and Cancel falls back to COMMON_I18N. */
export const SECURITY_DICT_PART_1: Record<string, Record<string, string>> = {
  "en": copyen.security,
  "es": copyes.security,
  "de": copyde.security,
  "fr": copyfr.security,
  "it": copyit.security,
  "pt-BR": copyptBR.security,
};
