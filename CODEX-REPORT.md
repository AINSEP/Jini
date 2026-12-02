# i18n-locales extraction report

Implemented across the supplied Tovu `serial-T24` and Jini `serial-J26` clones.

## Shared ownership

- Jini `packages/core/src/text/locales.ts` owns the 22 offered locales, their original order and native labels, explicit RTL flags, `Locale`, `LOCALE_NATIVE_LABELS`, `RTL_LOCALES`, and `isRtl({ locale })`. `LOCALES` and `ADMIN_LOCALES` name the same inventory. Exported through the public `@jini-ai/core/text` entry.
- Jini `packages/ui/src/features/i18n/LanguagePicker.tsx` owns the grid beside `I18nProvider`. Hosts supply `locales`, controlled `value`, `onChange`, and a `kit` with Button/Icon primitives. The keyboard helper lives in `language-picker.hooks.ts`; picker types document the native button contract.
- Picker includes radio semantics, one tab stop, wrapping arrow navigation with RTL horizontal reversal, Home/End, native button activation, focus movement, per-label direction/language, and existing agent handles. Its only UI copy is the existing `Language` key, already translated across all 21 non-English settings dictionaries.
- Existing Jini `LanguageTab` delegates to the new picker so there is one grid implementation. `I18nProvider` now derives its default RTL inventory from core, preserving Hebrew support for custom host options.
- Jini core/UI README sections describe imports, provider setup, injected primitives, controlled persistence, and provider synchronization.

## Tovu wiring

- Deleted `packages/contracts/src/admin-locales.ts`; no forwarding shell remains. Removed the locale forwarding export from `apps/admin/src/lib/settings-tabs.ts` too.
- Repointed all former locale consumers, including tests and the website locale-discovery tool, directly to `@jini-ai/core/text`.
- `SettingsUi.tsx` injects `LanguagePicker` through the existing Settings kit slot, translating the slot's `selectedLocale`/`onSelectLocale` props into picker `value`/`onChange` and injecting native Button plus host Icon. It contains no grid markup.
- The language ledger slice in `use-settings-ui.hooks.ts` remains host persistence wiring. Inspection showed no reusable grid logic there to extract; updated its ownership comment.

## Verification and limits

- Added locale and picker tests before implementing the exports/component. They cover inventory order/metadata, RTL tags, all 22 accessible labels, injected primitives, selection events, keyboard focus and RTL navigation, controlled updates, unknown selection, and an empty list. Updated existing Tovu locale imports and metadata assertions.
- Per dispatch, did not execute tests, builds, TypeScript checks, or installs. No red/green execution or green baseline is claimed. Did not edit lockfiles.
- Reviewed source/imports and ran `git diff --check` in both clones. Source searches show no remaining code reference to the deleted module and no grid markup in Tovu SettingsUi.
- Changes are source-only: publish compatible Jini core/UI artifacts and update consuming installations in the release workflow before running Tovu against them. Existing installed artifacts were not replaced. DoItForMe/Open Marketing source trees were not among the supplied writable clones; their integration recipe is in the Jini UI README.
- No commits or pushes performed. Changes are on disk in both supplied clones.
