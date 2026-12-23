---
"@jini-ai/theming": minor
"@jini-ai/ui": patch
"@jini-ai/chat": patch
---

Themes can give the admin shell a frame: a picture behind the page, frosted panels, a pill
navigation and a separate top bar. A theme's `manifest.json` may list `backdrop` pictures (light and
dark) and a `layout`; theme CSS has new optional frame tokens; `themeLook` and `applyThemeLook` mark
the root element, and `@jini-ai/theming/shell.css` draws the frame. `@jini-ai/theming/glass` is an
opt-in Glass theme: `createGlassTheme` takes the host's own pictures, and without them the page is a
soft gradient. `service.backdrop` answers for built-in themes too. A theme layered on a built-in keeps its pictures
and layout unless it brings its own, and removing the active theme returns to that built-in instead
of the default. Themes that use none of this look
as before.

The toggle thumb, search field, interactive-surface background, composer fade, popover, code toolbar
and embedded widget code block now read tokens that default to their previous colours.
