## 0.7.70

- Start Expo builds in the cloud and retry typed capacity refusals on a Mac.

- Bundle the calendar time zone library with the plugin and refresh the catalog of shipped files.

## 0.7.59

- Page through PDF signing suggestions and through blank IDs on a dense page. The Office viewer follows suggestion pages, and painted rule and checkbox processing yields on dense PDFs.

## 0.7.58

- A saved Cloudflare token without an Account ID now looks up the one account it reaches.

- Say why a Vercel Blob share link is refused and what to use instead. A public Blob download cannot carry `Cache-Control: no-store` or `X-Robots-Tag: noindex`, so the link is still refused. `ArtifactStorePort` gains an optional `unverifiedMessage` that the share service shows in place of the generic verification refusal, and keeps when cleanup also fails. The Vercel plugin no longer suggests adding a Blob token for share links.

## 0.7.53

- Warnings about work that does not stop are now saved. There is a new signal kind, `runaway_warning`, an optional store read, `readWarnings`, a `/warnings` route and a read tool, `observability_read_warnings`. The SQLite trace keeps them in a new table, `runaway_warnings`, which is made with its first row and cleared and aged like the other signal tables. A store without these keeps working as before. Warnings are not exported. Warnings in `createObservabilityServer` are now on by default when the store can save and read them, and the `sink` option is optional. Pass `warnings: false` to turn them off. The observability page lists them under Resources, and its first tab shows a warning card while one is still going on. The warning limits can be changed while the app runs. Pass `warningSettings` to the page for a form under Resources, and to the observability tools for `observability_read_warning_settings` and `observability_change_warning_settings`. A new `enabled` setting, on by default, turns the warnings off while the app runs.

## 0.7.51

- Publish the agent and provider plugin distributions before the catalog that references them.

## 0.7.47

- The bundled guides now require Orc-BASH for every feature in React and Expo apps, in one `core/<feature>/` layout shared by web and phone.

## 0.7.45

- Refresh the bundled Office and Spreadsheets entries for the shared file lists, live spreadsheet updates and UTF-16 text.

## 0.7.44

- `mountOffice` forwards `deleteDeck` and `onRequestDelete` to Slides. Calendar event details show local dates and the last included all-day date. Catalog re-pinned.

- Refresh the media proxy digest after restoring tool search vocabulary.

- Refresh Calendar integrity for the navigation, event chip, and adjacent-month styling changes.
- Refresh the bundled Calendar entry for the updated grid and toolbar assets.

## 0.7.30

- Catalog Higgsfield Media 1.2.1 and its bundled OAuth proxy files and digests. Point agent entries to @jini-ai/agent-plugins 0.7.31.

## 0.7.29

- Point provider entries to @jini-ai/provider-plugins 0.7.29. Agent entries stay on @jini-ai/agent-plugins 0.7.24.

## 0.7.28

- Point provider entries to @jini-ai/provider-plugins 0.7.28. Agent entries stay on @jini-ai/agent-plugins 0.7.24.

## 0.7.27

- Point provider entries to @jini-ai/provider-plugins 0.7.27. Agent entries stay on @jini-ai/agent-plugins 0.7.24.

## 0.7.26

- Point provider entries to @jini-ai/provider-plugins 0.7.26. Agent entries stay on @jini-ai/agent-plugins 0.7.24.

## 0.7.24

- Point agent entries to the 0.7.24 distribution of @jini-ai/agent-plugins and provider entries to @jini-ai/provider-plugins 0.7.24. No plugin content changes.

## 0.7.23

- Catalog points provider plugins at @jini-ai/provider-plugins 0.7.23.

## 0.7.22

- Catalog points provider plugins at @jini-ai/provider-plugins 0.7.22.

## 0.7.21

- Point agent entries to the 0.7.21 distribution, which adds the react, expo-rn, design-taste, database, operations and ai-engineering guide plugins and Calendar 0.1.2.

## 0.7.20

- Point agent entries to the 0.7.20 distribution and refresh the provider entries.

## 0.7.19

- Point agent entries to the 0.7.19 distribution and refresh the provider, Calendar 0.1.1 and Cloudflare 0.3.6 metadata and file digests.

## 0.7.18

- Includes Calendar and the updated SQLite trace provider digests.

## 0.7.17

- Pins the provider-plugins 0.7.17 digests.

## 0.7.16

- Pins the provider-plugins 0.7.16 digests.

## 0.7.15

- Pins the provider-plugins 0.7.15 digests.

## 0.7.14

- Pins provider-plugins 0.7.14 digests.

## 0.7.13

- Pins provider-plugins 0.7.13 digests.

## 0.7.7

### Changes

- List the bundled AINSEP browser plugin and its file integrity digests.

## 0.7.6

### Changes

- Version aligned with the 0.7.6 release.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Publish stable release metadata and refresh available source and license digests for provider and agent plugins.
- Include the xAI provider and ffmpeg transcode agent plugin while excluding model-proxy library folders from plugin discovery.

## 0.7.2

## 0.7.1

## 0.7.0

### Patch Changes

- 291a220: Read portable plugin metadata with legacy compatibility, ship host-neutral guidance, and regenerate agent catalog payload digests.

## 0.6.23

- Security hardening.

## 0.6.22

- Regenerated for @jini-ai/agent-plugins and @jini-ai/provider-plugins 0.6.22.

## 0.6.19

- Agent entries point at `@jini-ai/agent-plugins/<id>` (packageName `@jini-ai/agent-plugins`, path `<id>`); their digests leave out `__tests__/`. A provider with no `plugin-<id>` package is catalogued from `@jini-ai/provider-plugins`.
- Read agent plugins from the shared layout table (`scripts/lib/agent-plugin-packages.ts`): kind comes from the source, entries are keyed by kind and id, and the package name comes from the row, so a provider and its agent face can ship in one package.
- Refuse, instead of silently merging, two catalog sources that would collapse into one record (same kind and id, or the same publisher identity).
- Describe browser-only providers by their first browser declaration (`browser-provider:<kind>`) and require each declared browser bundle digest; no server contribution is invented.
- Name the catalog's host namespace (`CATALOG_HOST_NAMESPACE`).

## 0.6.17

### Patch Changes

- Version bump only.
