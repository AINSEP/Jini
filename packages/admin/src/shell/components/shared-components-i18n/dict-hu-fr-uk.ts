import * as copyhu from "../../../locales/shared/hu.js";
import * as copyfr from "../../../locales/shared/fr.js";
import * as copyuk from "../../../locales/shared/uk.js";
/** Shared-components copy for hu, fr, uk. Split from `../shared-components-i18n.ts` (size
 *  ratchet); that file is the public entry and documents the dictionary. */
export const SHARED_COMPONENTS_HU_FR_UK: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "hu": copyhu.shared,
  "fr": copyfr.shared,
  "uk": copyuk.shared,
};
