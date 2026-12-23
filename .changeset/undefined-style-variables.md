---
"@jini-ai/ui": patch
"@jini-ai/office": patch
"@jini-ai/admin": patch
---

Stylesheets no longer read CSS variables that nothing defines.

- `@jini-ai/ui` `variables.css`: material roles (panel, overlay, control, border width) now have values without a theme loaded.
- `@jini-ai/office`: sizes, fills, weights and selected/danger states in the PDF, Docs, Notes and Stickies stylesheets have fallbacks. The slide dialog scrim uses `--jini-overlay-bg` (it used the blur filter as a background, so there was no scrim).
- `@jini-ai/admin` `themes/default/admin.css`: defines the `--jini-admin-*` names its screens and shell read, at zero specificity, so a host's own values still win.
