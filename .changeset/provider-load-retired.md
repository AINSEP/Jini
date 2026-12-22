---
"@jini-ai/plugins": patch
---

A provider plugin that is disabled or times out while its setup is still running no longer publishes its provider factories. Boot and `loadProviderPlugins` now share one in-flight load of a provider plugin instead of retiring each other's.
