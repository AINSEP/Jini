# @jini-ai/theming

Portable design systems for Jini hosts. The browser and Node entry point exports the
[complete token table](src/contract.ts) as `themeTokens` and the required subset as
`requiredTokens`. The validator and the settings dialog both use that list.

## Get the default look

With Glide's CSS loaded as text (for example, Vite's
`@jini-ai/theme-glide/theme.css?raw`), put this one expression in a style element after
Jini's admin CSS.

```tsx
<style>{createThemeSheet({ css: glideCss, theme: defaultAdminTheme }, { allowedFontImports: ['https://fonts.googleapis.com/css2'] })}</style>
```

Import `createThemeSheet` from `@jini-ai/theming/fallback` and `defaultAdminTheme`
from `@jini-ai/ui/theme`. The builder orders imports, the combined fallback
and bridge, and the theme tokens. The built-in alternatives are
`@jini-ai/theme-mono` and `@jini-ai/theme-classic`. Each exports `theme.css` and
`manifest.json`. For an `AdminShell` with a `theme` prop, set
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

Use `checkThemePackage({ manifest, css, files }, policy)` to validate. The server's
JSON format uses `{ manifest, css, fonts }` with base64 strings keyed by font path.
The export result is ready for `importTheme({ package: exported })`.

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

Set and import share the local-write policy. Only the owner-facing transport should expose
removal. There is no removal tool. Expose the service through your own authorized transport. Pass its latest state and a
client implementing `set`, `importTheme`, `remove` and `exportActive` to
`<Appearance state={state} client={client} resolvedScheme={scheme} fontChoices={fontChoices} {...policy} />`
from `@jini-ai/theming/react`. The client can reject with a typed `AppearanceRefusalCode`
in `{ code }`; the component supplies its own copy. Import `@jini-ai/theming/react.css`. Refresh
the state after mutations. Use `composeThemeCss` with the active base, any imported layer,
and the saved font and accent to update the host style. The host resolves system mode and
can register package fonts from `service.fonts({ id })` using `FontFace`.

## File storage example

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
