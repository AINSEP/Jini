---
"@jini-ai/agent-plugins": patch
"@jini-ai/http-kit": patch
---

Looking up an installed plugin no longer reads every superseded revision on disk. A plugin with a readable shipped copy has only that copy indexed, and a plugin page file reads only the plugin it belongs to.

A host that builds `findTrustedPluginPackages` itself should forward the new optional `pluginId`; passing the lifecycle's function through already does.
