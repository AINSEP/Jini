---
"@jini-ai/admin": patch
---

A menu opened in the assistant dock's header (settings, chat history) no longer closes by itself when
the saved chat finishes loading. The header now stays mounted while the pane under it is rebuilt.

Hosts that bind the dock must now pass `useChatPaneNewTabLinks` from `@jini-ai/chat/react` in the
pane hooks, so links to other websites in the header still open in a new tab.

A header button that gets focus back from the dock no longer opens its tooltip over the conversation
after a mouse click. Keyboard focus still opens it.

A scrolled chat list stays where it was when the load finishes.
