---
"@jini-ai/chat": patch
"@jini-ai/admin": patch
---

The chat's runtime menu no longer shows a dead "Use API · BYOK — not configured" row. `ChatPane` takes an optional `onConfigureApi`; while API mode is unavailable the row reads "Set up", is clickable, closes the menu and calls it, and leaves the execution mode alone. Without the prop the row stays disabled as before, and once API mode is available it switches modes as before. The admin assistant dock passes it and opens the Settings page's AI agent tab, where the provider key is entered. `KitChatPaneProps` gains the prop.
