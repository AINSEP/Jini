---
"@jini-ai/admin": patch
---

Admin list hooks (form submissions, forms, comments, redirects, widgets, menus, media, email templates, collections, roles, theme pages) now subscribe to the content refresh bus themselves, so a change made elsewhere shows without the host wiring an events port.
