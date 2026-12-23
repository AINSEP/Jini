---
"@jini-ai/agent-plugins": patch
---

The note listing enabled agent plugins now stops adding full rows at 8 KiB. Plugins beyond that are named by id, so all stay loadable.
