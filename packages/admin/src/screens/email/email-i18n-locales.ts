import * as copypl from "../../screen-copy/email/pl.js";
import * as copyhu from "../../screen-copy/email/hu.js";
import * as copyfr from "../../screen-copy/email/fr.js";
import * as copyuk from "../../screen-copy/email/uk.js";
import * as copytr from "../../screen-copy/email/tr.js";
import * as copyth from "../../screen-copy/email/th.js";
import * as copyit from "../../screen-copy/email/it.js";
import * as copyhi from "../../screen-copy/email/hi.js";
import * as copyur from "../../screen-copy/email/ur.js";
import * as copybn from "../../screen-copy/email/bn.js";
/**
 * @file The second half of the Email screen's locale dictionaries, merged into `BASE_EMAIL_DICT` by
 * `email-i18n.ts` (split for file size only; the entries are the same dictionary, verbatim).
 */
export const EMAIL_DICT_MORE_LOCALES: Record<string, Record<string, string>> = {
  "pl": copypl.EMAIL_DICT_MORE_LOCALES,
  "hu": copyhu.EMAIL_DICT_MORE_LOCALES,
  "fr": copyfr.EMAIL_DICT_MORE_LOCALES,
  "uk": copyuk.EMAIL_DICT_MORE_LOCALES,
  "tr": copytr.EMAIL_DICT_MORE_LOCALES,
  "th": copyth.EMAIL_DICT_MORE_LOCALES,
  "it": copyit.EMAIL_DICT_MORE_LOCALES,
  "hi": copyhi.EMAIL_DICT_MORE_LOCALES,
  "ur": copyur.EMAIL_DICT_MORE_LOCALES,
  "bn": copybn.EMAIL_DICT_MORE_LOCALES,
};
