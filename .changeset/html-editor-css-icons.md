---
'@jini-ai/canvas': patch
---

The interactive HTML editor no longer adds a Font Awesome stylesheet from cdnjs.cloudflare.com to the page; nothing in the editor used it. A page that relied on that stylesheet must now load it itself.
