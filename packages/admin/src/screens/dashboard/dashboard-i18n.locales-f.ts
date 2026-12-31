import { DASHBOARD_LOCALES_F as copyhi } from "../../screen-copy/dashboard/hi.js";
import { DASHBOARD_LOCALES_F as copyur } from "../../screen-copy/dashboard/ur.js";
import { DASHBOARD_LOCALES_F as copybn } from "../../screen-copy/dashboard/bn.js";
/** @file Dashboard dictionary, locales hi, ur, bn — one slice of `DASHBOARD_DICT` (see `dashboard-i18n.ts`),
 *  split only to keep each file under the size limit. Values verbatim. */
export const DASHBOARD_LOCALES_F: Record<string, Record<string, string>> = {
  "hi": copyhi,
  "ur": copyur,
  "bn": copybn,
};
