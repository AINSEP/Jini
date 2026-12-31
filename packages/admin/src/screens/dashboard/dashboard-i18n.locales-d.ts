import { DASHBOARD_LOCALES_D as copyhu } from "../../screen-copy/dashboard/hu.js";
import { DASHBOARD_LOCALES_D as copyfr } from "../../screen-copy/dashboard/fr.js";
import { DASHBOARD_LOCALES_D as copyuk } from "../../screen-copy/dashboard/uk.js";
/** @file Dashboard dictionary, locales hu, fr, uk — one slice of `DASHBOARD_DICT` (see `dashboard-i18n.ts`),
 *  split only to keep each file under the size limit. Values verbatim. */
export const DASHBOARD_LOCALES_D: Record<string, Record<string, string>> = {
  "hu": copyhu,
  "fr": copyfr,
  "uk": copyuk,
};
