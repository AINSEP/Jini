---
'@jini-ai/file-processor': patch
---

The Word and PDF writers no longer lose the text inside elements they do not know, such as `details`, `address`, `button` or a custom element, or inside a table caption. Scripts, styles, templates and other non-content are still left out.
