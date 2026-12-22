---
"@jini-ai/chat": minor
"@jini-ai/connectors": minor
---

A composer plus-menu item can carry a `submenu` (rows with an icon and an optional on/off switch), shown inside the "+" menu with arrow-key support. `@jini-ai/connectors/react` adds `useConnectorsMenuItem` and `connectorsMenuItem` for a Connectors submenu. Items without `submenu` behave as before, except that when any item has a submenu, attach-files moves into the "+" menu.

A connection that needs sign-in shows that in its row and opens Manage instead of showing a switch.

The Connectors submenu also takes `errorText` and `scopeId`.
