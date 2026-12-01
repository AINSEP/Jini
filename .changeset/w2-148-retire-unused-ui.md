---
"@jini-ai/ui": minor
---

Retire the unused HTML viewer slide/presentation controls and iframe keep-alive pool,
including their root exports. Remove unused provider locale-detection and persistence
options, individual settings dictionary exports, `SettingsDialogDict`, and the root
`Locale`, `TranslationDict`, and `I18nProviderProps` type exports.

Hosts seed `I18nProvider` with `initialLocale` (or `fallbackLocale`) and own language
detection and persistence. `resolveSystemLocale` remains available through `@jini-ai/ui/core`;
document language/direction options and renderer translation type exports remain available.
The settings catalog drops 42 unused keys per locale and shares unchanged client names.

Removal details and restoration paths: `development/cut-log/w2-148.md`.
