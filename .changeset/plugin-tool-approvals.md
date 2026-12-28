---
"@jini-ai/core": patch
"@jini-ai/plugins": patch
"@jini-ai/daemon": patch
"@jini-ai/agent-plugins": patch
---

Apply the host approval policy to plugin contribution tools: `attachPluginContributionTools` accepts `applyApproval`, `registerEnabled` passes it on, and deleting and paying tools always ask once. A scheduled paying call to such a tool shows only the payment card.
