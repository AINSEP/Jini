---
"@jini-ai/agent-plugins": minor
---

Add `@jini-ai/agent-plugins/site/bundled-selection`: `readBundledPluginSelection` validates a host's parsed bundled-plugin selection file (shipped packages, default-enabled and "soon" plugins, retired ids) and reports the offending row and field with a typed error. It imports nothing, so build scripts can use it.
