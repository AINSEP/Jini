# Changelog

## 0.7.61

- Add a framework-free browser appearance runtime with cached startup and live updates. Register built-in theme folders from their manifests and control page and floating surfaces with theme tokens.

## 0.7.59

- Save token overrides per theme and light or dark mode. Edit or reset them in Appearance, or send a partial patch through the existing Appearance tool.

## 0.7.58

- Open existing appearance settings and assets in place through the server entry's Node file store. Let hosts read loose theme files and optionally report and omit missing fonts.

## 0.7.55

- Let hosts add actions to Theme files and opt into editing, copying, and downloading theme files. Add opt-in shell styles for clipped titles, sticky bars, and surface treatments.

## 0.7.48

- The Appearance page is in tabs: UI, Themes and Theme files. Hosts can add their own tabs (`extraTabs`), control the current one (`tab`, `onTabChange`) and replace its words (`copy`). Text that said "design system" now says "theme", and a theme exported without a usable name downloads as `theme.zip`.

- Themes can give the admin shell a frame: a picture behind the page, frosted panels, a pill navigation and a separate top bar. A theme's `manifest.json` may list `backdrop` pictures (light and dark) and a `layout`; theme CSS has new optional frame tokens; `themeLook` and `applyThemeLook` mark the root element, and `@jini-ai/theming/shell.css` draws the frame. `@jini-ai/theming/glass` is an opt-in Glass theme: `createGlassTheme` takes the host's own pictures, and without them the page is a soft gradient. `service.backdrop` answers for built-in themes too. A theme layered on a built-in keeps its pictures and layout unless it brings its own, and removing the active theme returns to that built-in instead of the default. Themes that use none of this look as before. The toggle thumb, search field, interactive-surface background, composer fade, popover, code toolbar and embedded widget code block now read tokens that default to their previous colours.

## 0.7.47

- `createAppearance` takes `maxImportedThemes`, `uniqueThemeNames`, `keepModeUnset` and `lock`, and the service has `migrateMode`. Stored themes are no longer cut off or renamed on read: themes over the import limit and names over 60 characters are kept, ids with `_` or capitals are accepted, and fonts stored as `0.woff2` are read like `fonts/0.woff2`.
