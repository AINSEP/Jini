---
"@jini-ai/user-management": patch
---

Attaching a key that would pass the per-site limit is now refused, so a site can no longer reach a state where none of its keys can be listed. The `list` failure passed to `attachedPolicy.report` now carries its `error`.
