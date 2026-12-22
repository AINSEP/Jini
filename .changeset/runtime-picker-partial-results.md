---
'@jini-ai/chat': patch
---

The agent picker accepts a partial agent list while detection is running: with `scanning` set it
shows no "No available code agents" state, and `ChatPane` (and `useChatPane` with the new optional
`agentsLoading`) keeps a selected agent that has not arrived yet instead of replacing it.
