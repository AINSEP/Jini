# @jini-ai/theming

Portable themes for Jini hosts. The browser and Node entry point exports the
[complete token table](src/contract.ts) as `themeTokens` and the required subset as
`requiredTokens`. The validator and the settings dialog both use that list.

## Switch themes and add one

A theme is one folder, `manifest.json` and `theme.css`, plus any fonts and pictures it lists (see
[Package format](#package-format)). One registry holds the themes a host offers:

```ts
import { defineBuiltInTheme } from '@jini-ai/theming';
import { createGlassTheme } from '@jini-ai/theming/glass';
import { classicTheme, glideTheme, monoTheme } from '@jini-ai/theming/themes';

export const themes = [glideTheme, monoTheme, classicTheme, createGlassTheme()] as const;
```

The first is the default. Give the same list to `createAppearance` (server) and `startAppearance`
(browser).

**Switch:** `await appearance.set({ theme: 'glass' })`. It saves through your `port`, repaints at
once, and other tabs follow.

**Add a theme:** drop its folder into the app and add one line to the registry:

```ts
defineBuiltInTheme('paper', { manifest: paperManifest, css: paperCss /* , files */ })
```

A person can also import the same folder or its zip on the Appearance page, with no rebuild.
`templatePackage([glideTheme.css])` writes a commented starting point.

### Optional

- **No flash on reload.** Pass `firstPaint: true` to `startAppearance`, and put the script below in
  the document head, after your stylesheets, as a classic script (not `module`, `defer` or `async`).

  ```ts
  import { appearanceFirstPaintScript } from '@jini-ai/theming/bootstrap';

  const tag = `<script>${appearanceFirstPaintScript({ cacheKey })}</script>`; // add nonce="…" under a CSP
  ```

  Fonts and pictures that would take the saved look over 1,500,000 characters are left out
  (`firstPaint: { maxChars }` changes that).
- **A preview window:** `live: false` paints the saved look and does not follow it.
- **Pictures your app serves:** `wallpapers: { glass: { picture: { light, dark }, preblurred } }`.
  `preblurred` is a second pair with the theme's `--shell-blur`, `--shell-saturate` and
  `--shell-brightness` already applied, at your usual window size, so wide windows need not blur
  while scrolling. The server's export does not include pictures given this way.
- **Your own tokens:** `tokenContract` replaces `themeTokens` wherever packages are checked or
  explained. Give it to `createAppearance`, `defineBuiltInTheme` and `Appearance` alike.
- **Files without folders:** `<Appearance looseFiles />`.

## Adopt live theming

1. **Register the theme folders.** Keep one ordered registry shared by the browser and
   server. Give each folder a stable ID, such as its directory name. The manifest supplies
   the display name and appearance metadata. The first registration is the default.

   ```ts
   import { defineBuiltInTheme } from '@jini-ai/theming';

   // Use the JSON, CSS text, and optional file bytes from the same folder.
   export const themes = [defineBuiltInTheme('paper', {
     manifest: paperManifest,
     css: paperCss,
     // files: { 'fonts/face.woff2': fontBytes, 'images/day.webp': dayBytes, ... },
   })] as const;
   ```

2. **Connect the service.** Create it with `createAppearance(store, { themes, ...policy })`
   from `@jini-ai/theming/server`. Expose the existing authorized `get()` and `set(patch)`
   operations through your transport. For imported assets, expose `fonts({ id })` and
   `backdrop({ id })` on the same transport. Supply those client methods to the browser's
   `port`. If the host delivers appearance-change notifications, implement
   `port.subscribe(invalidate)` by calling `invalidate` on those events and returning the
   unsubscribe function. A successful assistant mutation should emit the same notification.
   Continue using the host's tool registration policies.

3. **Start in the page head.** Load the host styles and
   `@jini-ai/theming/shell.css`. Bundle the following call into the startup script you
   execute in the head before mounting the app. For a parser-blocking first paint, load a
   classic bundle in the head without `async` or `defer`, or inline it with your CSP
   nonce. Give the inserted style elements the page's style nonce if required.

   ```ts
   import { defaultAdminTheme } from '@jini-ai/ui/theme';
   import { startAppearance } from '@jini-ai/theming/browser';

   const appearance = startAppearance({
     themes, fallback: defaultAdminTheme, port, ...policy,
     cacheKey: appearanceCacheKey,
     // nonce: styleNonce,
   });
   ```

   Use a cache key scoped to the app and appearance store, including the account when
   applicable. The call paints synchronously from cached preferences and token CSS, or
   from the default theme on a cache miss. Bundled assets are available at startup.
   Uploaded fonts and pictures arrive through the asset port. Approved remote font imports
   start after document load. Mount with `appearance.getSnapshot()` and subscribe for
   updates. `appearance.ready` settles after the initial server read attempt. Pass
   `onError` to handle cache, background refresh and asset failures. Call `appearance.dispose()`
   when tearing down the controller.

4. **Add a theme.** Create a folder with `manifest.json` and `theme.css` as described
   below. Add the folder to the shared registry with one `defineBuiltInTheme` call, or
   import it at runtime through the existing Appearance page or service. Register any
   packaged font and backdrop bytes under the paths named by the manifest. A theme can
   use only custom properties in its stylesheet. The package bridge maps them onto
   Jini's UI, chat, and shell inputs and supplies the fallback roles.

5. **Switch live.** Call `await appearance.set({ theme: 'paper' })` or pass a theme ID from
   `appearance.getSnapshot().state.themes`. Use the same method for mode, font, accent and
   token changes. Use `await appearance.update(() => port.importTheme(input))` and
   `appearance.update(() => port.remove(input))` for authorized mutations that return
   the updated state. Other tabs using the same cache key refresh after a saved change.
   Call `appearance.refresh()` if your host handles server invalidation separately.

   In React, use `useSyncExternalStore(appearance.subscribe, appearance.getSnapshot)`
   to obtain `{ state, scheme }`. Pass those values as `state` and `resolvedScheme`
   to the package's `Appearance` component. Give its client the runtime's `set` method
   and implement the import and removal actions with `update` as above. Pass through the
   existing export operation. On `AdminShell`, use `themeMode="stylesheet"` if providing
   a theme prop and use the resolved scheme for `colorScheme`. For a host that starts in
   rail mode, the shell stylesheet uses the active manifest's pill setting live.

## Apply a theme

With the theme's CSS loaded as text, put this one expression in a style element after
Jini's admin CSS.

```tsx
<style>{createThemeSheet({ css: themeCss, theme: defaultAdminTheme }, { allowedFontImports: ['https://fonts.googleapis.com/css2'] })}</style>
```

Import `createThemeSheet` from `@jini-ai/theming/fallback` and `defaultAdminTheme`
from `@jini-ai/ui/theme`. The builder orders imports, the combined fallback
and bridge, and the theme tokens. Themes are not npm packages: the host ships each
theme's `theme.css` and `manifest.json` (see Package format). For an `AdminShell` with a `theme` prop, set
`themeMode="stylesheet"` so host rules can override shell values. The default
`themeMode="inline"` keeps existing hosts unchanged. Set `data-color-scheme` on
the document root to the resolved light or dark scheme.

## Package format

- Include a UTF-8 `manifest.json` (16 KB maximum) with a name, an optional description,
  `schemes: ["light", "dark"]` and an optional hex preview for each scheme.
- Include UTF-8 `theme.css` (32 KB maximum). Set custom properties only in `:root`,
  `:root[data-color-scheme="light"]` or `:root[data-color-scheme="dark"]`.
  Set required tokens in `:root` or in both scheme blocks. Include a nonempty dark block.
- Optionally list up to eight WOFF2 files (300 KB each) as
  `{ family, weight, style, file: "fonts/brand.woff2" }` in the manifest's `fonts` list.
  Font imports must be leading HTTPS imports on the host allowlist, which defaults to empty.
  Other resource functions, `!important` and reserved `--jini-*` properties are rejected.
- Optionally list `backdrop: { light, dark }` pictures (`images/name.webp`, `.png` or `.jpg`, 2 MB
  each by default) and `layout: { navigation: "pill", topbar: "separate" }`. Use
  `"docked"` or `"integrated"` to opt out of those arrangements on a layered theme.
  See Frame themes.

Use `checkThemePackage({ manifest, css, files }, policy)` to validate. The server's
JSON format uses `{ manifest, css, fonts, images }` with base64 strings keyed by file path.
The export result is ready for `importTheme({ package: exported })`.

## Frame themes

A theme can also frame the admin shell and assistant dock: a picture behind the page, frosted
panels with gaps between them, a pill navigation and a separate top bar. A theme that sets none of
the frame tokens (the `Frame` group in the token table), lists no pictures and asks for no layout is
left as it was. The page and dock can use `--panel-tint` and `--panel-opacity` to
differ from the navigation. Floating menus and dialogs can use `--float-blur` and
`--float-shadow` independently of the shell panels. Omitted values use the shell or
overlay defaults.

1. To offer the built-in Glass theme, add one from `@jini-ai/theming/glass` to the `themes` you give
   `createAppearance`: `glassTheme`, or `createGlassTheme` with your own pictures.

   ```ts
   import { createGlassTheme } from '@jini-ai/theming/glass';

   const glass = createGlassTheme({ pictures: {
     light: { type: 'webp', bytes: dayBytes }, dark: { type: 'webp', bytes: nightBytes },
   } });
   ```

   Glass ships no pictures. Without them the panels float over a soft gradient made from the
   `--canvas-*` tokens. Yours pass the same size and file checks as an imported package's, and a
   refused one throws an error with code `THEME_PICTURE_INVALID`. Its panels keep body text at
   4.5:1 even over pure black or pure white, so any picture is safe. `createGlassTheme({ panels: 'clear' })`
   lets more of the picture through and gives up that guarantee.
2. Load `@jini-ai/theming/shell.css` after Jini's admin and dock styles.
3. Whenever the theme changes, mark the root element:

   ```ts
   import { applyThemeLook, themeLook } from '@jini-ai/theming';

   applyThemeLook(document.documentElement, themeLook({
     sheets: [themeCss], layout: card.layout, backdrop,
   }, policy)); // the same font import policy as createAppearance
   ```

   Take `backdrop` from `service.backdrop({ id })`, which is empty for a theme without pictures.
   For a theme of your own you can also give addresses the page can load, such as `/day.webp`.
   The look's CSS also hands the theme's tokens to `shell.css`, which reads them as
   `--jini-theming-<token name>`. If you render the attributes on a server, render `look.css` with them.
4. For the pill navigation, give `AdminShell` `railDefaultCollapsed`.

A theme pasted or imported on top of a built-in keeps that built-in's pictures and layout unless it
brings its own. Removing the active theme returns to the built-in it was layered on.

Picture addresses are written into a `<style>` element, so a content security policy must allow
them (`data:` for the ones `service.backdrop` returns). The panels turn solid, and the picture is dropped, when the
reader asks for reduced transparency or more contrast, or the browser cannot blur behind a panel.

## Damaged settings

If `appearance.json` contains unreadable data, `get()` returns defaults with a `settingsError`
message. A missing file returns defaults without an error. Before the next save the service copies
the unreadable file to `appearance.damaged-<sha256>.json` through the same store, so a custom store
must accept that key. If the copy fails, the save fails and the original stays.

## Wire a host

```ts
import { createAppearance, createAppearanceToolRegistrations } from '@jini-ai/theming/server';

const policy = { allowedFontImports: ['https://fonts.googleapis.com/css2'] };
const fontChoices = [{
  id: 'inter-tight', label: 'Inter Tight', family: 'Inter Tight',
  importUrl: 'https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600&display=swap',
}];
// Supply at least one built-in with its manifest and CSS text. The first is the default.
const service = createAppearance(store, { ...policy, themes: [glide, mono, classic], fontChoices });
for (const tool of createAppearanceToolRegistrations({ appearance: service, policy: toolPolicy })) {
  registry.register(tool);
}
```

Set and import share the local-write policy. The `appearance.remove` assistant tool requires
delete approval through the tool executor. Expose the service through your own authorized transport.
Pass its latest state and a
client implementing `set`, `importTheme`, `remove` and `exportActive` to
`<Appearance state={state} client={client} resolvedScheme={scheme} fontChoices={fontChoices} {...policy} />`
from `@jini-ai/theming/react`. The client can reject with a typed `AppearanceRefusalCode`
in `{ code }`; the component supplies its own copy. Import `@jini-ai/theming/react.css`. Refresh
the state after mutations. Pass the service's complete state as the second argument to
`composeThemeCss` with the active base and any imported layer as the first argument. This
applies saved font, accent, and mode-specific token values. Set one accent for both light and
dark with `set({ accent: '#315ca8' })`, or pass `accent: null` to restore the theme defaults.
Mode-specific token values take precedence, including a separately saved `--highlight`.
The host resolves system mode and can register package fonts from `service.fonts({ id })` using `FontFace`.

### Edit theme tokens from a host page

```ts
// Call from the same render/update cycle that reads appearance.getSnapshot().
const editor = appearance.getTokenEditor('dark'); // omit the mode to use the displayed scheme
const opacity = editor.tokens.find(token => token.name === '--shell-opacity');
await editor.setToken('--shell-opacity', '60%');
await editor.setToken('--shell-opacity', null);
await editor.reset(); // Clear token overrides for both modes of this theme.
```

Each row includes the token name, optional `definition` from the host contract,
the current CSS declaration (`value`), and any saved `override` for that scheme.
Subscribe with `appearance.subscribe` and read a fresh editor after each change.
Writes from an editor target the theme and mode captured when it was read.

The service and the `appearance.set` assistant tool accept the same payloads.
Send `{ themeId, mode: 'light', tokens: { '--shell-opacity': '60%' } }` for a partial update,
the same payload with a null value to reset one token, or `{ themeId, mode: 'light', reset: true }`
to clear the theme's token overrides in both modes. The earlier `{ themeId, tokens: null }`
reset also works. The service saves these edits in `state.tokenOverrides[themeId][mode]`,
leaving the theme files, selected theme, display mode, font and accent settings intact.
The tool applies token edits and resets directly under the host's appearance write policy.

The page has three tabs, `ui`, `themes` and `files`. Add your own with
`extraTabs={[{ id: 'logo', label: 'Logo', content: <Logo />, before: 'themes' }]}` (leave `before`
out to add at the end). To control the current tab pass `tab` and `onTabChange`, for example from
your router. `copy` replaces any of the words; `defaultAppearanceCopy` lists them. Token names,
token descriptions and package validation messages are not part of it.

## File storage

Use the Node adapter to read and write the existing settings and asset layout in a
private directory provisioned by the host. The store opens existing font and image
folders in place. For new imports it stages both kinds of asset together, renames
one directory into place, then saves the settings. The same logical keys work for
both layouts. If multiple processes mutate the same appearance
store, pass the same cross-process lock to each service through its `lock` option.

```ts
import { createAppearanceFileStore } from '@jini-ai/theming/server';

const appearanceStore = await createAppearanceFileStore({ directory });
```

For a host file picker, `readThemeUpload` accepts `looseFiles: true` to
match selected assets to their package folder names. Set `skipMissingFonts:
true` to omit missing fonts and get their paths in the result's `missingFonts`
field. The remaining files still have to meet the package validation rules.

### Custom stores

Use one service instance per store. Reads return `undefined` for missing keys and
`write` must atomically replace the whole value. This Node adapter uses a private
host-owned directory with no other writers, keeps keys flat, and refuses symlinks.

```ts
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AppearanceStore } from '@jini-ai/theming/server';

export async function fileStore(directory: string): Promise<AppearanceStore> {
  const root = resolve(directory); // Existing private directory provisioned by the host.
  if (await realpath(root) !== root) throw new Error('Use a storage directory without symlinks.');
  const file = (key: string) => join(root, 'key-' + encodeURIComponent(key));
  const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
  async function refuseSymlink(path: string) {
    const stat = await lstat(path).catch(error => { if (!missing(error)) throw error; });
    if (stat?.isSymbolicLink()) throw new Error('Appearance storage refuses symlinks.');
  }
  return {
    async read(key) {
      const path = file(key);
      await refuseSymlink(path);
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
        .catch(error => { if (!missing(error)) throw error; });
      if (!handle) return undefined;
      try { return await handle.readFile(); } finally { await handle.close(); }
    },
    async write(key, bytes) {
      const path = file(key);
      await refuseSymlink(path);
      const temp = await mkdtemp(join(root, '.appearance-'));
      try {
        const pending = join(temp, 'value');
        await writeFile(pending, bytes, { flag: 'wx', mode: 0o600 });
        await rename(pending, path);
      } finally { await rm(temp, { recursive: true, force: true }); }
    },
    async remove(key) {
      const path = file(key);
      await refuseSymlink(path);
      await rm(path, { force: true });
    },
  };
}
```

Enable `themeFileTools` on `Appearance` for a CSS editor, theme duplication, and downloads of the active CSS and a starter package. The editor saves to a new theme through the existing import action. To add host controls to the same tab, pass `extraThemeFiles`.

### Frame your own shell

On a framed shell, place `data-shell-topbar-title` on a top-bar title, `data-shell-page-pill` on a horizontal group of controls, and `data-shell-sticky-bar` on a bar that should stay at the top of its scroll container. Use `data-shell-surface="float"` for floating surfaces and `data-shell-surface="card"` for card surfaces.

The frame itself matches Jini's class names. A host with its own shell markup tags its elements
with `data-shell-region`, and each gets the rules of Jini's class for that part, at the same
specificity:

| Hook | Matches | What a framed theme gives it |
| --- | --- | --- |
| `data-shell-region="layout"` | `.jini-admin-layout` | The gaps between panels and the padding around them |
| `data-shell-region="nav"` | `.cms-nav` | An outlined, frosted panel; nearly solid at 900px and narrower |
| `data-shell-region="main"` | `.jini-admin-main-col` | An outlined, frosted panel around the top bar and page |
| `data-shell-region="topbar"` | `.jini-admin-topbar` | No background of its own; its own pill with a separate top bar |
| `data-shell-region="page"` | `.jini-admin-content` | Its own outline with a separate top bar |
| `data-shell-region="chat-dock"` | `.admin-chat-dock` | An outlined, frosted panel; nearly solid at 640px and narrower |

- Make `layout` a row holding `nav`, `main` and `chat-dock`, and `main` a flex column holding
  `topbar`, then `page`. A separate top bar needs `main` inside `layout`.
- Frosted panels are painted behind `main` and `chat-dock`, so an element wrapping them must not
  have a background of its own.
- The collapsed pill navigation has no hook, because it restyles the items inside Jini's sidebar.
  A tagged `nav` stays a full panel.
- When the dock is shown as the page itself, leave its hook off, or add the class `is-page`.
