---
"@jini-ai/ui": patch
"@jini-ai/office": patch
---

Add optional host hooks. Without them the markup is unchanged.

- `ResourceMonitorDialog`: `total`, `notes`, `title` (also the accessible name) and `dataAttributes`.
- `FileTile` and `FolderTile`: `title` and `dataAttributes`; `FileTile` also takes a decorative `previewSrc`.
- `ToolItem.dialog`: a dialog drawn beside the toolbar, so it and its typed text survive the tool moving in or out of "More tools".
