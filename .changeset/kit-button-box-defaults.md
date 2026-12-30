---
"@jini-ai/ui-kit": patch
---

`@jini-ai/ui-kit/react/native/styles.css` now gives `.jini-btn` a default padding, corner radius, inherited font and pointer cursor, so buttons in a plain ConfirmDialog are no longer small and square. The defaults sit in the `host-base.jini-kit` cascade layer at zero specificity, so existing host and screen rules still win.
