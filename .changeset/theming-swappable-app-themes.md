---
"@jini-ai/theming": patch
---

Add `live: false` to `startAppearance` for preview windows that paint the cached look without following it.

Paint the saved theme before the app's modules load: pass `firstPaint: true` to `startAppearance` and inline `appearanceFirstPaintScript` from the new `@jini-ai/theming/bootstrap` entry in the document head.
