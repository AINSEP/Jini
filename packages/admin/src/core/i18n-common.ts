import * as copyes from "../locales/common/es.js";
import * as copyid from "../locales/common/id.js";
import * as copyde from "../locales/common/de.js";
import * as copyzhCN from "../locales/common/zh-CN.js";
import * as copyzhTW from "../locales/common/zh-TW.js";
import * as copyptBR from "../locales/common/pt-BR.js";
import * as copyru from "../locales/common/ru.js";
import * as copyfa from "../locales/common/fa.js";
import * as copyar from "../locales/common/ar.js";
import * as copyja from "../locales/common/ja.js";
import * as copyko from "../locales/common/ko.js";
import * as copypl from "../locales/common/pl.js";
import * as copyhu from "../locales/common/hu.js";
import * as copyfr from "../locales/common/fr.js";
import * as copyuk from "../locales/common/uk.js";
import * as copytr from "../locales/common/tr.js";
import * as copyth from "../locales/common/th.js";
import * as copyit from "../locales/common/it.js";
import * as copyhi from "../locales/common/hi.js";
import * as copyur from "../locales/common/ur.js";
import * as copybn from "../locales/common/bn.js";
import * as copyen from "../locales/common/en.js";
/**
 * @file Cross-feature UI-chrome words shared by every `*-i18n.ts` dictionary in the host's admin —
 * verbs/nouns that recur verbatim across many features (Save, Cancel, Delete, Edit, Enable,
 * Disable, Status, Title, Name, Label, Kind, Timestamp, Updated, Trash, More, and the two save-flow
 * participles). Seeded from real duplication found across the existing per-feature dictionaries
 * (a `grep`-and-diff pass, not guessed) — every value here already matched byte-for-byte across
 * 3+ feature files before this file existed.
 *
 * Deliberately excludes nav/taxonomy nouns like "Content", "People", "Operations", "Marketing",
 * "Studio", "Pages" even though some also repeat across files — those are the admin sidebar's own
 * category vocabulary (canonical source: `admin-nav-i18n.ts`), not generic chrome, and a feature
 * page's use of e.g. "Pages" as a breadcrumb label is coincidental overlap, not the same concept.
 *
 * A feature dictionary looks up its own keys first; only falls back here on a miss (see
 * `createDictionaryTranslator` in `dictionary-translator.ts`). Adding a new language is one block
 * here plus one block per feature file that actually has feature-specific copy — this file is
 * where an entry only has to be translated ONCE instead of once per feature. Moved feature
 * dictionaries pass `ADMIN_COMMON_I18N` as that translator's `commonDictionary`.
 *
 * Only the product-neutral entries live here. A host whose own common words name its product keeps
 * those in its own dictionary and composes it over this one per locale (`{ ...ADMIN_COMMON_I18N[locale],
 * ...hostEntries }`), so a product string never ships inside a reusable package.
 *
 * This does NOT cover the Settings dialog's own content (tab names, form labels inside it) — that
 * ships as a SEPARATE dictionary in the `@jini-ai/ui` package
 * (`packages/ui/src/features/i18n/dictionaries/`), on purpose: that package is reusable across
 * hosts, so a host-specific dictionary has no business living inside it. Same shape/fallback
 * convention as this file, but a genuinely separate dictionary that must be extended on its own —
 * adding a language here does not add it there. Check both before assuming a locale is fully done.
 */
import type { TranslationRow } from "./i18n-types.js";
import { BASE_COMMON_I18N } from "./i18n-common-base.js";

import { COMMON_EXTRA_KEYS } from "../locales/common-keys.js";

const COMMON_EXTRA_VALUES: Record<string, TranslationRow<typeof COMMON_EXTRA_KEYS>> = {
  "es": copyes.COMMON_EXTRA_VALUES,
  "id": copyid.COMMON_EXTRA_VALUES,
  "de": copyde.COMMON_EXTRA_VALUES,
  "zh-CN": copyzhCN.COMMON_EXTRA_VALUES,
  "zh-TW": copyzhTW.COMMON_EXTRA_VALUES,
  "pt-BR": copyptBR.COMMON_EXTRA_VALUES,
  "ru": copyru.COMMON_EXTRA_VALUES,
  "fa": copyfa.COMMON_EXTRA_VALUES,
  "ar": copyar.COMMON_EXTRA_VALUES,
  "ja": copyja.COMMON_EXTRA_VALUES,
  "ko": copyko.COMMON_EXTRA_VALUES,
  "pl": copypl.COMMON_EXTRA_VALUES,
  "hu": copyhu.COMMON_EXTRA_VALUES,
  "fr": copyfr.COMMON_EXTRA_VALUES,
  "uk": copyuk.COMMON_EXTRA_VALUES,
  "tr": copytr.COMMON_EXTRA_VALUES,
  "th": copyth.COMMON_EXTRA_VALUES,
  "it": copyit.COMMON_EXTRA_VALUES,
  "hi": copyhi.COMMON_EXTRA_VALUES,
  "ur": copyur.COMMON_EXTRA_VALUES,
  "bn": copybn.COMMON_EXTRA_VALUES,
};

const COMMON_EXTRA_I18N: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(COMMON_EXTRA_VALUES).map(([locale, values]) => [locale, Object.fromEntries(COMMON_EXTRA_KEYS.map((key, index) => {
    return [key, values[index]!];
  }))]),
);

/** "Wrap: on"/"Wrap: off" for every read-only code viewer (plugin files, theme templates). Moved here
 *  from plugins-i18n on 2026-10-10 when the template viewer got the same toggle. */
const CODE_WRAP_I18N: Record<string, Record<string, string>> = {
  "ar": copyar.CODE_WRAP_I18N,
  "bn": copybn.CODE_WRAP_I18N,
  "de": copyde.CODE_WRAP_I18N,
  "es": copyes.CODE_WRAP_I18N,
  "fa": copyfa.CODE_WRAP_I18N,
  "fr": copyfr.CODE_WRAP_I18N,
  "hi": copyhi.CODE_WRAP_I18N,
  "hu": copyhu.CODE_WRAP_I18N,
  "id": copyid.CODE_WRAP_I18N,
  "it": copyit.CODE_WRAP_I18N,
  "ja": copyja.CODE_WRAP_I18N,
  "ko": copyko.CODE_WRAP_I18N,
  "pl": copypl.CODE_WRAP_I18N,
  "pt-BR": copyptBR.CODE_WRAP_I18N,
  "ru": copyru.CODE_WRAP_I18N,
  "th": copyth.CODE_WRAP_I18N,
  "tr": copytr.CODE_WRAP_I18N,
  "uk": copyuk.CODE_WRAP_I18N,
  "ur": copyur.CODE_WRAP_I18N,
  "zh-CN": copyzhCN.CODE_WRAP_I18N,
  "zh-TW": copyzhTW.CODE_WRAP_I18N,
};

const DRAFT_RECOVERY_I18N: Record<string, Record<string, string>> = {
  "es": copyes.DRAFT_RECOVERY_I18N,
  "de": copyde.DRAFT_RECOVERY_I18N,
  "it": copyit.DRAFT_RECOVERY_I18N,
  "zh-CN": copyzhCN.DRAFT_RECOVERY_I18N,
  "zh-TW": copyzhTW.DRAFT_RECOVERY_I18N,
  "ar": copyar.DRAFT_RECOVERY_I18N,
  "fa": copyfa.DRAFT_RECOVERY_I18N,
  "ru": copyru.DRAFT_RECOVERY_I18N,
  "ja": copyja.DRAFT_RECOVERY_I18N,
  "id": copyid.DRAFT_RECOVERY_I18N,
  "pt-BR": copyptBR.DRAFT_RECOVERY_I18N,
  "ko": copyko.DRAFT_RECOVERY_I18N,
  "pl": copypl.DRAFT_RECOVERY_I18N,
  "hu": copyhu.DRAFT_RECOVERY_I18N,
  "fr": copyfr.DRAFT_RECOVERY_I18N,
  "uk": copyuk.DRAFT_RECOVERY_I18N,
  "tr": copytr.DRAFT_RECOVERY_I18N,
  "th": copyth.DRAFT_RECOVERY_I18N,
  "hi": copyhi.DRAFT_RECOVERY_I18N,
  "ur": copyur.DRAFT_RECOVERY_I18N,
  "bn": copybn.DRAFT_RECOVERY_I18N,
};

const BUILT_IN_I18N: Record<keyof typeof BASE_COMMON_I18N, string> = {
  "es": copyes.BUILT_IN_I18N,
  "de": copyde.BUILT_IN_I18N,
  "it": copyit.BUILT_IN_I18N,
  "zh-CN": copyzhCN.BUILT_IN_I18N,
  "zh-TW": copyzhTW.BUILT_IN_I18N,
  "ar": copyar.BUILT_IN_I18N,
  "fa": copyfa.BUILT_IN_I18N,
  "ru": copyru.BUILT_IN_I18N,
  "ja": copyja.BUILT_IN_I18N,
  "id": copyid.BUILT_IN_I18N,
  "pt-BR": copyptBR.BUILT_IN_I18N,
  "ko": copyko.BUILT_IN_I18N,
  "pl": copypl.BUILT_IN_I18N,
  "hu": copyhu.BUILT_IN_I18N,
  "fr": copyfr.BUILT_IN_I18N,
  "uk": copyuk.BUILT_IN_I18N,
  "tr": copytr.BUILT_IN_I18N,
  "th": copyth.BUILT_IN_I18N,
  "hi": copyhi.BUILT_IN_I18N,
  "ur": copyur.BUILT_IN_I18N,
  "bn": copybn.BUILT_IN_I18N,
};

/** The titled "could not load" box every admin screen shows when its first read fails. */
const LOAD_FAILURE_I18N: Record<string, Record<string, string>> = {
  "es": copyes.LOAD_FAILURE_I18N,
  "de": copyde.LOAD_FAILURE_I18N,
  "it": copyit.LOAD_FAILURE_I18N,
  "zh-CN": copyzhCN.LOAD_FAILURE_I18N,
  "zh-TW": copyzhTW.LOAD_FAILURE_I18N,
  "ar": copyar.LOAD_FAILURE_I18N,
  "fa": copyfa.LOAD_FAILURE_I18N,
  "ru": copyru.LOAD_FAILURE_I18N,
  "ja": copyja.LOAD_FAILURE_I18N,
  "id": copyid.LOAD_FAILURE_I18N,
  "pt-BR": copyptBR.LOAD_FAILURE_I18N,
  "ko": copyko.LOAD_FAILURE_I18N,
  "pl": copypl.LOAD_FAILURE_I18N,
  "hu": copyhu.LOAD_FAILURE_I18N,
  "fr": copyfr.LOAD_FAILURE_I18N,
  "uk": copyuk.LOAD_FAILURE_I18N,
  "tr": copytr.LOAD_FAILURE_I18N,
  "th": copyth.LOAD_FAILURE_I18N,
  "hi": copyhi.LOAD_FAILURE_I18N,
  "ur": copyur.LOAD_FAILURE_I18N,
  "bn": copybn.LOAD_FAILURE_I18N,
};

/** The native "leave this page?" prompt every editor's dirty guard shows. */
const LEAVE_GUARD_I18N: Record<string, Record<string, string>> = {
  "es": copyes.LEAVE_GUARD_I18N,
  "fr": copyfr.LEAVE_GUARD_I18N,
  "de": copyde.LEAVE_GUARD_I18N,
  "it": copyit.LEAVE_GUARD_I18N,
  "pt-BR": copyptBR.LEAVE_GUARD_I18N,
  "id": copyid.LEAVE_GUARD_I18N,
  "pl": copypl.LEAVE_GUARD_I18N,
  "tr": copytr.LEAVE_GUARD_I18N,
  "hu": copyhu.LEAVE_GUARD_I18N,
  "ru": copyru.LEAVE_GUARD_I18N,
  "uk": copyuk.LEAVE_GUARD_I18N,
  "ar": copyar.LEAVE_GUARD_I18N,
  "fa": copyfa.LEAVE_GUARD_I18N,
  "ur": copyur.LEAVE_GUARD_I18N,
  "hi": copyhi.LEAVE_GUARD_I18N,
  "bn": copybn.LEAVE_GUARD_I18N,
  "th": copyth.LEAVE_GUARD_I18N,
  "ja": copyja.LEAVE_GUARD_I18N,
  "ko": copyko.LEAVE_GUARD_I18N,
  "zh-CN": copyzhCN.LEAVE_GUARD_I18N,
  "zh-TW": copyzhTW.LEAVE_GUARD_I18N,
};

const EDITOR_AND_WIDGET_I18N: Record<string, Record<string, string>> = {
  "en": copyen.EDITOR_AND_WIDGET_I18N,
  "es": copyes.EDITOR_AND_WIDGET_I18N,
  "id": copyid.EDITOR_AND_WIDGET_I18N,
  "de": copyde.EDITOR_AND_WIDGET_I18N,
  "zh-CN": copyzhCN.EDITOR_AND_WIDGET_I18N,
  "zh-TW": copyzhTW.EDITOR_AND_WIDGET_I18N,
  "pt-BR": copyptBR.EDITOR_AND_WIDGET_I18N,
  "ru": copyru.EDITOR_AND_WIDGET_I18N,
  "fa": copyfa.EDITOR_AND_WIDGET_I18N,
  "ar": copyar.EDITOR_AND_WIDGET_I18N,
  "ja": copyja.EDITOR_AND_WIDGET_I18N,
  "ko": copyko.EDITOR_AND_WIDGET_I18N,
  "pl": copypl.EDITOR_AND_WIDGET_I18N,
  "hu": copyhu.EDITOR_AND_WIDGET_I18N,
  "fr": copyfr.EDITOR_AND_WIDGET_I18N,
  "uk": copyuk.EDITOR_AND_WIDGET_I18N,
  "tr": copytr.EDITOR_AND_WIDGET_I18N,
  "th": copyth.EDITOR_AND_WIDGET_I18N,
  "it": copyit.EDITOR_AND_WIDGET_I18N,
  "hi": copyhi.EDITOR_AND_WIDGET_I18N,
  "ur": copyur.EDITOR_AND_WIDGET_I18N,
  "bn": copybn.EDITOR_AND_WIDGET_I18N,
};

export const ADMIN_COMMON_I18N: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(BASE_COMMON_I18N).map(([locale, values]) => {
    const builtIn = BUILT_IN_I18N[locale as keyof typeof BASE_COMMON_I18N];
    return [locale, { ...values, "Built-in": builtIn, ...DRAFT_RECOVERY_I18N[locale], ...CODE_WRAP_I18N[locale], ...LEAVE_GUARD_I18N[locale], ...LOAD_FAILURE_I18N[locale], ...EDITOR_AND_WIDGET_I18N[locale], ...Object.entries(COMMON_EXTRA_I18N).find(([extraLocale]) => extraLocale === locale)?.[1] }];
  }),
);
