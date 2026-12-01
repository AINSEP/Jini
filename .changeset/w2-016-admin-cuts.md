---
"@jini-ai/admin": minor
---

Retire unused implementation exports and the duplicate scoped pixel-size parser in the Media and Library screens. Import `parseOptionalPixelSize` from `@jini-ai/admin/media`; `mediaItemPath` now lives beside the Media tab hooks. Consolidate the supplemental Media translations as `MEDIA_ADDONS_I18N`.

The Media card viewport hook now returns only `isPhone` and accepts an empty required object. Card metadata now returns only size, date, and the original date-time value. The internal library panel receives its injected hooks through `hooks`, and editor fields receive their controller as one object.
