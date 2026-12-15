---
"@jini-ai/agent-plugins": minor
---

Publish the react, expo-rn, design-taste, database, operations and ai-engineering guide plugins, each as its own subpath (`@jini-ai/agent-plugins/<name>` resolves to its `plugin.json`, and `<name>/*` to its files). Update software-engineering from 0.2.1 to 0.4.3; its system-design skill no longer ships the two references adapted from the unlicensed yennanliu/CS_basics. Each plugin carries its own LICENSE, NOTICE and THIRD_PARTY_NOTICES.md for the skills it vendors. The React bindings keep their `./react/...` entries; the new `./react/*` pattern only adds the guide's files.
