---
"@jini-ai/chat": patch
"@jini-ai/admin": patch
"@jini-ai/ui": patch
---

The chat's runtime menu no longer shows a dead "Use API · BYOK — not configured" row. `ChatPane` takes an optional `onConfigureApi`; while API mode is unavailable the row reads "Set up", is clickable, closes the menu and calls it, and leaves the execution mode alone. Without the prop the row stays disabled as before, and once API mode is available it switches modes as before. `KitChatPaneProps` gains the prop.

The admin assistant dock passes it and opens Settings > AI agent with `view=api-key` next to `tab=execution`. `ExecutionTab` takes an optional `apiKeyFirst` and, when it is set, shows the API key side with the key form even while the saved mode is Local CLI; arriving saves nothing. A click on either side of the switch, the highlighted "API key" side included, saves that mode as before and ends the view. The `view` value leaves the address at once, so Back and a reload open the tab the normal way, and an unknown value is ignored. A key saved while the saved mode is Local CLI (only possible from that view) also makes API the mode; a failed save changes nothing.
