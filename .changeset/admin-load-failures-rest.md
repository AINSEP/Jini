---
'@jini-ai/admin': patch
'@jini-ai/ui': patch
---

The remaining admin screens that fail to load now say what failed, show the server's reason and offer Try again (Plugins, Taxonomy, Menus, the menu editor, Analytics, the Database timeline, the visitor assistant's saved settings and cookie consent readiness). Email reads that had no Retry button now have one, and a refused read shows the server's code. `useCursorPages` has a new optional `reload` that reads the first page again.
