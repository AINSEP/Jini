import { ADMIN_COMMON_I18N } from "../core/i18n-common.js";
import { createDictionaryTranslator, mergeLocaleOverlays, type LocaleDictionary } from '@jini-ai/core/text';
import { POSTS_LIST_I18N } from '../posts/posts-i18n/posts-list-i18n.js';
import { POSTS_TRASH_DIALOG_I18N } from '../posts/posts-i18n/posts-trash-dialog-i18n.js';
import { POSTS_LIST_SORT_I18N } from '../posts/posts-i18n/posts-list-sort-i18n.js';
import { PAGES_LOCALES_A } from "./pages-i18n.locales-a.js";
import { PAGES_LOCALES_B } from "./pages-i18n.locales-b.js";
import { PAGES_LOCALES_C } from "./pages-i18n.locales-c.js";
import { PAGES_LOCALES_D } from "./pages-i18n.locales-d.js";
/**
 * @file Spanish dictionary for the Pages list screen (`Pages.tsx`). `PageEditor.tsx` is
 * deliberately out of scope — see the admin translation dispatch notes — so its strings aren't
 * here.
 *
 * Keyed one level deeper by locale so a second locale is a second top-level entry rather than a
 * second file. `t()` falls back to `COMMON_I18N` via `createDictionaryTranslator`, same as
 * `trash-i18n.ts`.
 *
 * Also covers `rules.ts`'s `pageRowMenuItems` row-menu labels (Edit/Publish/Unpublish/Delete),
 * reusing `features/posts/posts-i18n.ts`'s exact vocabulary for the same words since
 * `pageRowMenuItems` mirrors `postRowMenuItems` verbatim. "Publish" was already shared with the
 * Theme Pages tab's own copy below; "Unpublish" (added 2026-09-22, replacing "Disable" — see
 * `rules.ts`'s own header for why) reuses `features/collections/collections-i18n.ts`'s translations
 * verbatim, the same word for the same action on a different entity type.
 *
 * The confirm dialog composes `{t("Move")} "{title}" {t("to trash? It will disappear…")}`.
 * In `ja`, `ko`, `tr`, `hi`, `ur`, and `bn`, the verb is in the trailing fragment after the
 * quoted title, so `Move` supplies a contextual prefix instead of repeating the verb. The parity
 * test still excludes this key in these locales because the prefixes were previously empty.
 * Shared list/trash and sort copy comes from the Posts slices; common labels and fallback come
 * from `ADMIN_COMMON_I18N`. Composition preserves the published Pages keys and values.
 */

/** Keep the published dictionary's keys intact while sharing only identical labels. */
function selectTranslations({ dictionary, keys }: { dictionary: LocaleDictionary; keys: readonly string[] }, _options = {}): LocaleDictionary {
  return Object.fromEntries(Object.entries(dictionary).map(([locale, entries]) => [
    locale, Object.fromEntries(Object.entries(entries).filter(([key]) => keys.includes(key))),
  ]));
}

export const PAGES_DICT: Record<string, Record<string, string>> = mergeLocaleOverlays({
  base: { ...PAGES_LOCALES_A, ...PAGES_LOCALES_B, ...PAGES_LOCALES_C, ...PAGES_LOCALES_D },
}, { overlays: [
  selectTranslations({ dictionary: ADMIN_COMMON_I18N, keys: ["Edit", "Delete", "Creating…", "Title", "Status", "Updated", "More"] }),
  selectTranslations({ dictionary: POSTS_LIST_I18N, keys: ["Content", "Unpublish", "Slug", "Untitled", 'Actions for "{title}"'] }),
  selectTranslations({ dictionary: POSTS_TRASH_DIALOG_I18N, keys: ["Move", "Move to trash?", "Move to trash", "to trash? It will disappear from the site and from this list."] }),
  POSTS_LIST_SORT_I18N,
] });

/** `PAGES_DICT` had no exported `t` at all before this fix — `rules.ts`'s `pageRowMenuItems` and
 *  `use-pages.hooks.ts` each built their own no-fallback `PAGES_DICT[locale]?.[key] ?? key` closure
 *  inline. `createDictionaryTranslator` falls through to `COMMON_I18N` before the raw English key,
 *  same as `trash-i18n.ts`.
 * Now: the fallback is `ADMIN_COMMON_I18N`.
 */
export const t = createDictionaryTranslator({ featureDictionary: PAGES_DICT }, { commonDictionary: ADMIN_COMMON_I18N });
