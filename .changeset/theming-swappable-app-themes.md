---
"@jini-ai/theming": patch
---

Add `live: false` to `startAppearance` for preview windows that paint the cached look without following it.

Paint the saved theme before the app's modules load: pass `firstPaint: true` to `startAppearance` and inline `appearanceFirstPaintScript` from the new `@jini-ai/theming/bootstrap` entry in the document head.

The Glass theme takes new colours (white ink on its accent, a darker chat composer well), and `createGlassTheme({ panels: 'clear' })` lets more of a picture through. `shell.css` updates framed themes: the pill navigation starts level with the page and shrinks with the window, and dialogs with info tips and sticky bars blur correctly. `themeLook` accepts `preblurred` pictures and `startAppearance` takes `wallpapers` for pictures the host serves. Two optional tokens, `--composer-fill` and `--placeholder`, are new.

Glide, Mono and Classic are opt-in built-in themes from the new `@jini-ai/theming/themes` entry.

Hosts can pass their own `tokenContract` wherever theme packages are checked or explained. `templatePackage` builds a starter theme, `zipTheme` and `downloadTheme` are public from `@jini-ai/theming/browser`, and `Appearance` takes `looseFiles` to accept a theme's files without their folders.
