---
"@jini-ai/core": patch
"@jini-ai/plugins": patch
"@jini-ai/agent-plugins": patch
---

A plugin that ships with the engine or the host now keeps its `jini` publisher id in a host that uses its own identity namespace, with no missing-id warning. The host's own section still wins when present, and plugins that a user adds are read through the host's namespace only.
