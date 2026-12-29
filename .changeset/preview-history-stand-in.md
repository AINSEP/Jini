---
'@jini-ai/ui': patch
---

Previews built by `buildSrcDoc` no longer throw when the previewed app calls `history.pushState` or `history.replaceState` with a URL. In the sandboxed frame, an in-memory history takes over after the native call refuses; fragment routes are mirrored into `location.hash`, but `location.pathname` and `location.search` still cannot change.
