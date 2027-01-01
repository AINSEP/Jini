## 0.7.70

- The confirm dialog's consequence line is now a sentence ("Cannot be undone.") and can be translated through `confirmLabels.consequences`. It is no longer shown a second time when the body already says it. The confirm button's accessible name still states it.

## 0.7.65

- `@jini-ai/ui-kit/react/native/styles.css` now gives `.jini-btn` a default padding, corner radius, inherited font and pointer cursor, so buttons in a plain ConfirmDialog are no longer small and square. The defaults sit in the `host-base.jini-kit` cascade layer at zero specificity, so existing host and screen rules still win.

## 0.7.58

- Keep ghost icon buttons and row menu triggers visually bare under host button styles.

- Use an icon for the Add connector close button while keeping its translated tooltip and accessible name.

## 0.7.56

- Keep native selects usable when the browser or webview exposes a CSS namespace without feature detection.

## 0.7.55

- Truncate long selected labels with an ellipsis in browsers that support customizable native selects.

## 0.7.49

- Buttons that use the shared tooltip layer stay in place again when the kit's native stylesheet is loaded. The bubble styles now apply only to the kit's own tooltip.

## 0.7.48

- New optional stylesheet `@jini-ai/ui-kit/react/native/dialog.css` for Dialog and ConfirmDialog. Dialog now renders a `.jini-dialog-header` with the close button first, then the title; host CSS that expects the title or close button as a direct child of the dialog needs updating.

- New optional stylesheets `@jini-ai/admin/react/data-table.css` and `@jini-ai/admin/media/react/media.css`. `@jini-ai/ui-kit/react/native/styles.css` now also styles the menu, the tooltip, danger and warning buttons, form fields (text, text area, select) and toned notices. The media library's text can be translated with the `media()` option `useMessages`, and the text ConfirmDialog supplies itself with the KitProvider prop `confirmLabels`. English stays the default.

- Show the loading label beside a visible ring that stays still with reduced motion.

## 0.7.47

- Make disabled native buttons look disabled.

- The native `IconButton` now uses the ghost look when no `variant` is given, instead of the filled primary one.

## 0.7.44

- Add `@jini-ai/core/recoverable-lazy`. ui-kit and the user-management screens bind it to React, so their behaviour is unchanged.

- A tab whose build was replaced is no longer reloaded automatically. The view shows the failed import and a Reload button, also for Vite's "Unable to preload CSS" error and for lazy views under a plain `KitErrorBoundary`. `tryReloadStaleChunk` is deprecated and refuses to reload a hidden page.

- Offer a recoverable React lazy loader with deployment reload and import retry states.

## 0.7.6

### Changes

- Ship a prebuilt UI kit binding for host reuse.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Allow hosts to inject hooks into controls, dialogs, and providers.
- Use shared agent-handle attributes and expand native-control and secret-input contract checks.

## 0.7.2

## 0.7.1

## 0.7.0

## 0.6.23

- Security hardening.

# @jini-ai/ui-kit

## 0.6.19

- Released with the fixed `@jini-ai/*` group; no changes of its own.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.16

### Patch Changes

- Remove the GitHub Copilot CLI agent: its def, `createCopilotStreamHandler`/`CopilotStreamEvent`,
  account model discovery and the `@github/copilot-sdk` optional peer, the MCP installer's `copilot`
  slug, and its icon. A saved `copilot` agent id no longer resolves (`getAgentDef` returns `null`).
  CopilotKit/AG-UI is unrelated and unchanged.

  Drop peers no runtime entry loads: `express` from core and http-kit (type-only imports; type
  consumers keep `@types/express`), `vue` from ui-kit, `react-dom` from vibecoding.

## 0.6.13

## 0.6.12

## 0.6.11

## 0.6.10

## 0.1.5 — 2026-10-22

- 2026-10-22: Complexity refactors, coverage.

## 0.1.4 — 2026-10-13

- Break facade/native import cycles: native dialogs pick the provider's Button through a context-only lookup (`NativeButton` fallback; `nativeActions` still forces native), and `ToastRegion` creates its Toast elements. No API change.

## 0.1.2

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.1.1).

## 0.1.1 — 2026-10-05

- Native menu items step by their position among enabled items (from the render closure) instead of re-querying the menu ref. Same order as `focus()`; arrow keys skip a disabled item. Behavior unchanged.

## 0.1.0

- First published release.
