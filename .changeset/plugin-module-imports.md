---
'@jini-ai/agent-plugins': patch
---

Served plugin modules have every relative `.mjs` import renamed, including ones that follow a regex literal or a nested template string. A module that cannot be parsed is refused.
