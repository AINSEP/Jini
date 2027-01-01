import * as copyja from "../../../locales/shared/ja.js";
import * as copyko from "../../../locales/shared/ko.js";
import * as copypl from "../../../locales/shared/pl.js";
/** Shared-components copy for ja, ko, pl. Split from `../shared-components-i18n.ts` (size
 *  ratchet); that file is the public entry and documents the dictionary. */
export const SHARED_COMPONENTS_JA_KO_PL: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "ja": copyja.shared,
  "ko": copyko.shared,
  "pl": copypl.shared,
};
