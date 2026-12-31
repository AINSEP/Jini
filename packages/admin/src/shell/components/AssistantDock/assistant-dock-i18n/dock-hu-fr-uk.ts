import * as copyhu from "../../../../locales/dock/hu.js";
import * as copyfr from "../../../../locales/dock/fr.js";
import * as copyuk from "../../../../locales/dock/uk.js";
/** Assistant dock chrome copy for hu, fr, uk. Split from `../assistant-dock-i18n.ts` (size
 *  ratchet); that file is the public entry and documents the dictionary. */
export const ASSISTANT_DOCK_HU_FR_UK: Record<string, Record<string, string>> = {
  "hu": copyhu.dock,
  "fr": copyfr.dock,
  "uk": copyuk.dock,
};
