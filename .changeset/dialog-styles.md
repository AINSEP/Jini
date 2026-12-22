---
"@jini-ai/ui-kit": patch
---

New optional stylesheet `@jini-ai/ui-kit/react/native/dialog.css` for Dialog and ConfirmDialog. Dialog
now renders a `.jini-dialog-header` with the close button first, then the title; host CSS that expects
the title or close button as a direct child of the dialog needs updating.
