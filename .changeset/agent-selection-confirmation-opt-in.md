---
"@jini-ai/core": patch
"@jini-ai/daemon": patch
---

`chat.select_agent` runs without a confirmation card by default. Hosts that want one set `requireAgentSelectionConfirmation: true`; a capability that declares `requiresConfirmation` itself is still gated. The frontend session header names are exported as `FRONTEND_SESSION_HEADERS`.
