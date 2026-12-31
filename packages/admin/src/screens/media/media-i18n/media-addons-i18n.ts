import { MEDIA_ADDONS_I18N as copyes } from "../../../screen-copy/media/es.js";
import { MEDIA_ADDONS_I18N as copyid } from "../../../screen-copy/media/id.js";
import { MEDIA_ADDONS_I18N as copyde } from "../../../screen-copy/media/de.js";
import { MEDIA_ADDONS_I18N as copyzhCN } from "../../../screen-copy/media/zh-CN.js";
import { MEDIA_ADDONS_I18N as copyzhTW } from "../../../screen-copy/media/zh-TW.js";
import { MEDIA_ADDONS_I18N as copyptBR } from "../../../screen-copy/media/pt-BR.js";
import { MEDIA_ADDONS_I18N as copyru } from "../../../screen-copy/media/ru.js";
import { MEDIA_ADDONS_I18N as copyfa } from "../../../screen-copy/media/fa.js";
import { MEDIA_ADDONS_I18N as copyar } from "../../../screen-copy/media/ar.js";
import { MEDIA_ADDONS_I18N as copyja } from "../../../screen-copy/media/ja.js";
import { MEDIA_ADDONS_I18N as copyko } from "../../../screen-copy/media/ko.js";
import { MEDIA_ADDONS_I18N as copypl } from "../../../screen-copy/media/pl.js";
import { MEDIA_ADDONS_I18N as copyhu } from "../../../screen-copy/media/hu.js";
import { MEDIA_ADDONS_I18N as copyfr } from "../../../screen-copy/media/fr.js";
import { MEDIA_ADDONS_I18N as copyuk } from "../../../screen-copy/media/uk.js";
import { MEDIA_ADDONS_I18N as copytr } from "../../../screen-copy/media/tr.js";
import { MEDIA_ADDONS_I18N as copyth } from "../../../screen-copy/media/th.js";
import { MEDIA_ADDONS_I18N as copyit } from "../../../screen-copy/media/it.js";
import { MEDIA_ADDONS_I18N as copyhi } from "../../../screen-copy/media/hi.js";
import { MEDIA_ADDONS_I18N as copyur } from "../../../screen-copy/media/ur.js";
import { MEDIA_ADDONS_I18N as copybn } from "../../../screen-copy/media/bn.js";
/** Supplemental Media translations, grouped by locale.
 * The eight area groups have disjoint keys and share the same 21 locales; product overlays still apply last.
 */
export const MEDIA_ADDONS_I18N: Record<string, Record<string, string>> = {
  "es": copyes,
  "id": copyid,
  "de": copyde,
  "zh-CN": copyzhCN,
  "zh-TW": copyzhTW,
  "pt-BR": copyptBR,
  "ru": copyru,
  "fa": copyfa,
  "ar": copyar,
  "ja": copyja,
  "ko": copyko,
  "pl": copypl,
  "hu": copyhu,
  "fr": copyfr,
  "uk": copyuk,
  "tr": copytr,
  "th": copyth,
  "it": copyit,
  "hi": copyhi,
  "ur": copyur,
  "bn": copybn,
};

/** Original area slices share the consolidated translations. */
function addonSlice({ keys }: { keys: readonly string[] }, _options = {}): Record<string, Record<string, string>> {
  return Object.fromEntries(Object.entries(MEDIA_ADDONS_I18N).map(([locale, dictionary]) => [
    locale, Object.fromEntries(keys.flatMap(key => dictionary[key] === undefined ? [] : [[key, dictionary[key]]])),
  ]));
}
export const MEDIA_AUDIT_STRINGS = addonSlice({ keys: ["Close", "Previous asset", "Next asset", "Media", "Loading media…"] });
export const MEDIA_IMPORT_STRINGS = addonSlice({ keys: ["Remote image URL", "Import from URL", "Importing…", "Imported image alt text (optional)", "Could not import media."] });
export const MEDIA_DIALOG_STRINGS = addonSlice({ keys: ["Upload image", "Import", "Enter an https:// image URL.", "https"] });
export const MEDIA_PROVENANCE_STRINGS = addonSlice({ keys: ["Created by", "Unknown", "Provider", "Model"] });
export const MEDIA_TRASH_STRINGS = addonSlice({ keys: ["Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.", "Kept until deleted", "{days} days left", "Trash is empty.", "Media you trash appears here.", "Restore", "failed to restore"] });
export const MEDIA_SHAPE_STRINGS = addonSlice({ keys: ["Long image"] });
export const MEDIA_LINK_STRINGS = addonSlice({ keys: ["That media item wasn't found."] });
export const MEDIA_TOOLBAR_STRINGS = addonSlice({ keys: ["Extra large", "Size", "Small", "Medium", "Large", "Upload video", "Upload image or video"] });
