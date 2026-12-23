---
'@jini-ai/admin': patch
'@jini-ai/ui-kit': patch
---

New optional stylesheets `@jini-ai/admin/react/data-table.css` and `@jini-ai/admin/media/react/media.css`.
`@jini-ai/ui-kit/react/native/styles.css` now also styles the menu, the tooltip, and danger and warning
buttons. The media library's text can be translated with the `media()` option `useMessages`, and the text
ConfirmDialog supplies itself with the KitProvider prop `confirmLabels`. English stays the default.
